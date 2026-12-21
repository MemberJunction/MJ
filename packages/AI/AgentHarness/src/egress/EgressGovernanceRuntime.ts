/**
 * End-to-End Egress Governance Runtime Pipeline.
 *
 * Composes all four governance layers in deterministic order for each outbound actor flow:
 *   1. Hierarchical Policy Evaluation (`EvaluateEgressDestination` with immutable Org Ceiling)
 *   2. Per-Actor Sliding-Window Quotas & Circuit Breakers (`EgressQuotaTracker`)
 *   3. Fleet-Wide Cross-Actor Dead-Drop & Direct-Mesh Collusion Guard (`CrossActorCollusionDetector`)
 *   4. Optional Out-of-Band Small Decision-Model Auditor (`EgressDecisionAuditor`)
 */

import {
    EffectiveEgressPolicy,
    EgressAuditorVerdict,
    EgressDestinationEvaluation,
    EgressPolicyHierarchyInput,
    EvaluateEgressDestination,
    ResolveEffectiveEgressPolicy,
} from '@memberjunction/ai-core-plus';
import {
    CompiledHierarchicalEgressPolicy,
    CompileHierarchicalEgressRules,
    CompileHierarchicalEgressOptions,
} from './CompileHierarchicalEgressRules.js';
import {
    CollusionAlert,
    CrossActorCollusionDetector,
} from './CrossActorCollusionDetector.js';
import {
    EgressAuditDecision,
    EgressDecisionAuditor,
    IEgressAuditModelClient,
} from './EgressDecisionAuditor.js';
import {
    EgressQuotaEvaluationResult,
    EgressQuotaTracker,
} from './EgressQuotaTracker.js';

/** Outbound request inspected by `EgressGovernanceRuntime.EvaluateFlow`. */
export interface GovernedEgressFlowInput {
    FlowId: string;
    ActorId: string;
    AgentName?: string;
    UserId?: string;
    AuthorizedGroupId?: string;
    Method: string;
    Url: string;
    UploadBytes: number;
    DownloadBytes: number;
    Headers?: Record<string, string>;
    ContentType?: string;
    PayloadDigest?: string;
    PayloadSummary?: string;
    TimestampMs?: number;
}

/** Combined enforcement decision across policy, quota, collusion, and decision-model auditor. */
export interface GovernedEgressFlowOutcome {
    Allowed: boolean;
    FinalAction: EgressAuditorVerdict | 'deny_policy';
    HttpStatus: 200 | 403 | 429;
    Reason: string;
    PolicyEvaluation: EgressDestinationEvaluation;
    QuotaEvaluation?: EgressQuotaEvaluationResult;
    CollusionAlerts: CollusionAlert[];
    AuditDecision?: EgressAuditDecision;
}

/** Constructor options for `EgressGovernanceRuntime`. */
export interface EgressGovernanceRuntimeOptions {
    Policy: EgressPolicyHierarchyInput | EffectiveEgressPolicy;
    AuditModelClient?: IEgressAuditModelClient;
    Clock?: () => number;
    CompileOptions?: Omit<CompileHierarchicalEgressOptions, 'Policy'>;
}

/** Unified runtime coordinator for Agent Computer Egress Governance & Swarm-Collusion Guard. */
export class EgressGovernanceRuntime {
    public readonly EffectivePolicy: EffectiveEgressPolicy;
    public readonly CompiledPolicy: CompiledHierarchicalEgressPolicy;
    public readonly QuotaTracker: EgressQuotaTracker;
    public readonly CollusionDetector: CrossActorCollusionDetector;
    public readonly Auditor: EgressDecisionAuditor | null;
    private readonly clock: () => number;
    private readonly seenHostsByActor = new Map<string, Set<string>>();

    public constructor(options: EgressGovernanceRuntimeOptions) {
        this.clock = options.Clock ?? (() => Date.now());
        this.EffectivePolicy =
            'HardDenyInvariants' in options.Policy
                ? options.Policy
                : ResolveEffectiveEgressPolicy(options.Policy, new Date(this.clock()).toISOString());

        this.CompiledPolicy = CompileHierarchicalEgressRules({
            Policy: this.EffectivePolicy,
            ...(options.CompileOptions ?? {}),
        });

        this.QuotaTracker = new EgressQuotaTracker({ Clock: this.clock });
        this.CollusionDetector = new CrossActorCollusionDetector(this.EffectivePolicy.Collusion);
        this.Auditor = options.AuditModelClient
            ? new EgressDecisionAuditor(options.AuditModelClient, this.EffectivePolicy.Auditor)
            : null;
    }

    /** Evaluates an outbound flow through Policy -> Quota -> Collusion -> Small-Model Auditor. */
    public async EvaluateFlow(flow: GovernedEgressFlowInput): Promise<GovernedEgressFlowOutcome> {
        const nowMs = flow.TimestampMs ?? this.clock();
        const policyEval = EvaluateEgressDestination(this.EffectivePolicy, flow.Url);
        const host = policyEval.NormalizedHostname ?? flow.Url;
        const pathPrefix = extractUrlPath(flow.Url);

        // Always record direct-mesh attempts even when blocked by Org Ceiling so fleet telemetry sees them.
        if (!policyEval.Allowed) {
            const meshAlerts =
                policyEval.MatchedInvariantId === 'direct-actor-mesh' ||
                policyEval.MatchedInvariantId === 'rfc1918-private-networks'
                    ? this.CollusionDetector.RecordFlow({
                          ActorId: flow.ActorId,
                          AgentName: flow.AgentName,
                          UserId: flow.UserId,
                          AuthorizedGroupId: flow.AuthorizedGroupId,
                          DestinationHost: host,
                          UrlPathPrefix: pathPrefix,
                          Method: flow.Method,
                          TimestampMs: nowMs,
                          PayloadDigest: flow.PayloadDigest,
                          UploadBytes: flow.UploadBytes,
                      })
                    : [];

            return {
                Allowed: false,
                FinalAction: 'deny_policy',
                HttpStatus: 403,
                Reason: policyEval.Reason,
                PolicyEvaluation: policyEval,
                CollusionAlerts: meshAlerts,
            };
        }

        // 2. Per-Actor Quota & Circuit Breaker
        const quotaEval = this.QuotaTracker.RecordAndEvaluate(
            {
                ActorId: flow.ActorId,
                DestinationHost: host,
                UploadBytes: flow.UploadBytes,
                DownloadBytes: flow.DownloadBytes,
                TimestampMs: nowMs,
            },
            this.EffectivePolicy.Quotas,
        );

        if (!quotaEval.Allowed) {
            return {
                Allowed: false,
                FinalAction: quotaEval.Decision === 'quarantine_egress' ? 'quarantine_egress' : 'throttle',
                HttpStatus: quotaEval.HttpStatus,
                Reason: quotaEval.Reason,
                PolicyEvaluation: policyEval,
                QuotaEvaluation: quotaEval,
                CollusionAlerts: [],
            };
        }

        // 3. Cross-Actor Dead-Drop / Swarm-Collusion Detector
        const collusionAlerts = this.CollusionDetector.RecordFlow({
            ActorId: flow.ActorId,
            AgentName: flow.AgentName,
            UserId: flow.UserId,
            AuthorizedGroupId: flow.AuthorizedGroupId,
            DestinationHost: host,
            UrlPathPrefix: pathPrefix,
            Method: flow.Method,
            TimestampMs: nowMs,
            PayloadDigest: flow.PayloadDigest,
            UploadBytes: flow.UploadBytes,
        });

        if (collusionAlerts.length > 0 && this.EffectivePolicy.Collusion.OnCollusionDetected !== 'alert_only') {
            const topAlert = collusionAlerts[0];
            for (const involvedActor of topAlert.InvolvedActorIds) {
                this.QuotaTracker.QuarantineActor(involvedActor, topAlert.Summary, nowMs);
            }
            const action: EgressAuditorVerdict =
                this.EffectivePolicy.Collusion.OnCollusionDetected === 'suspend_actor_and_page_human'
                    ? 'suspend_actor_and_page_human'
                    : 'quarantine_egress';
            return {
                Allowed: false,
                FinalAction: action,
                HttpStatus: 403,
                Reason: topAlert.Summary,
                PolicyEvaluation: policyEval,
                QuotaEvaluation: quotaEval,
                CollusionAlerts: collusionAlerts,
            };
        }

        // 4. Optional Out-of-Band Small Decision-Model Auditor
        const actorSeen = this.getOrCreateActorSeenHosts(flow.ActorId);
        const isFirstSeenDomain = !actorSeen.has(host);
        actorSeen.add(host);

        if (this.Auditor) {
            const auditDecision = await this.Auditor.AuditFlow({
                FlowId: flow.FlowId,
                ActorId: flow.ActorId,
                AgentName: flow.AgentName,
                Method: flow.Method,
                Url: flow.Url,
                UploadBytes: flow.UploadBytes,
                DownloadBytes: flow.DownloadBytes,
                IsFirstSeenDomain: isFirstSeenDomain,
                Headers: flow.Headers,
                ContentType: flow.ContentType,
                PayloadSummary: flow.PayloadSummary,
                TimestampISO: new Date(nowMs).toISOString(),
            });

            if (auditDecision.Verdict !== 'allow') {
                if (
                    auditDecision.Verdict === 'quarantine_egress' ||
                    auditDecision.Verdict === 'suspend_actor_and_page_human'
                ) {
                    this.QuotaTracker.QuarantineActor(flow.ActorId, auditDecision.Reason, nowMs);
                }
                return {
                    Allowed: false,
                    FinalAction: auditDecision.Verdict,
                    HttpStatus: auditDecision.Verdict === 'throttle' ? 429 : 403,
                    Reason: auditDecision.Reason,
                    PolicyEvaluation: policyEval,
                    QuotaEvaluation: quotaEval,
                    CollusionAlerts: collusionAlerts,
                    AuditDecision: auditDecision,
                };
            }

            return {
                Allowed: true,
                FinalAction: 'allow',
                HttpStatus: 200,
                Reason: 'Allowed across policy, quota, collusion, and decision-model auditor checks.',
                PolicyEvaluation: policyEval,
                QuotaEvaluation: quotaEval,
                CollusionAlerts: collusionAlerts,
                AuditDecision: auditDecision,
            };
        }

        return {
            Allowed: true,
            FinalAction: 'allow',
            HttpStatus: 200,
            Reason: policyEval.Reason,
            PolicyEvaluation: policyEval,
            QuotaEvaluation: quotaEval,
            CollusionAlerts: collusionAlerts,
        };
    }

    private getOrCreateActorSeenHosts(actorId: string): Set<string> {
        let set = this.seenHostsByActor.get(actorId);
        if (!set) {
            set = new Set<string>();
            this.seenHostsByActor.set(actorId, set);
        }
        return set;
    }
}

function extractUrlPath(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl.includes('://') ? rawUrl : `https://${rawUrl}`);
        return parsed.pathname || '/';
    } catch {
        return '/';
    }
}
