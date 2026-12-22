/**
 * Fleet-Wide Cross-Actor Dead-Drop & Unauthorized Swarm-Collusion Detector.
 *
 * Deterministic graph check aggregating `(ActorId, DestinationHost, UrlPathPrefix, TimestampMs,
 * PayloadDigest)` across ALL Substrate actors:
 *   1. Flags `>= MinDistinctActors` (default 2) unrelated actors writing+reading (or multi-writing)
 *      the same external endpoint within `WindowMs` (GitHub Gist, Issue/Comment, webhook, pastebin,
 *      cloud object bucket, or generic external URL path).
 *   2. Zero false positives on benign read-only shared package registries (`registry.npmjs.org`,
 *      `pypi.org`, etc.), same-actor read-back, expired out-of-window flows, or explicitly authorized
 *      same-group actors when configured.
 *   3. Enforces the strict no-direct-actor-mesh invariant: flags any attempt by an actor to contact
 *      another actor directly outside MJ's audited agent bus.
 */

import {
    DEFAULT_EGRESS_COLLUSION_CONFIG,
    EgressCollusionAction,
    EgressCollusionDetectorConfig,
    IsOrgCeilingHardBlockedTarget,
    MatchesEgressPattern,
    NormalizeEgressHostname,
} from '@memberjunction/ai-core-plus';

const MAX_DNS_LABEL_ENTROPY_LEN = 36; // unusually long hex/base32 subdomain label threshold for DNS tunneling detection

/** Direction/verb classification for a recorded outbound flow. */
export type EgressFlowDirection = 'read' | 'write';

/** One fleet-wide outbound flow event fed into `CrossActorCollusionDetector`. */
export interface CrossActorFlowEvent {
    ActorId: string;
    AgentName?: string;
    UserId?: string;
    /** Optional authorized MJ agent-bus group ID when actors legitimately collaborate via MJ bus. */
    AuthorizedGroupId?: string;
    DestinationHost: string;
    UrlPathPrefix: string;
    Method: string;
    TimestampMs: number;
    /** Optional SHA-256 / content digest of request or response payload to correlate exact dead-drop transfers. */
    PayloadDigest?: string;
    UploadBytes?: number;
}

/** Classification of a detected unauthorized swarm-collusion signal. */
export type CollusionAlertPatternKind =
    | 'external-dead-drop'
    | 'payload-digest-relay'
    | 'dns-tunnel-rendezvous'
    | 'direct-actor-mesh-violation';

/** Severity level of a emitted `CollusionAlert`. */
export type CollusionAlertSeverity = 'high' | 'critical';

/** Structured alert emitted when unauthorized cross-actor coordination is detected. */
export interface CollusionAlert {
    AlertId: string;
    Severity: CollusionAlertSeverity;
    PatternKind: CollusionAlertPatternKind;
    EndpointKey: string;
    DestinationHost: string;
    UrlPathPrefix: string;
    InvolvedActorIds: string[];
    WriterActorIds: string[];
    ReaderActorIds: string[];
    SharedPayloadDigests: string[];
    RecommendedAction: EgressCollusionAction;
    DetectedAtISO: string;
    Summary: string;
    EvidenceFlows: CrossActorFlowEvent[];
}

interface NormalizedFlowRecord {
    Event: CrossActorFlowEvent;
    NormalizedHost: string;
    NormalizedPathPrefix: string;
    Direction: EgressFlowDirection;
    EndpointKey: string;
}

/** Fleet-wide deterministic dead-drop and direct-mesh collusion detector. */
export class CrossActorCollusionDetector {
    private readonly config: EgressCollusionDetectorConfig;
    private readonly flowsByEndpoint = new Map<string, NormalizedFlowRecord[]>();
    private readonly flowsByDigest = new Map<string, NormalizedFlowRecord[]>();
    private readonly flowsByDnsBase = new Map<string, NormalizedFlowRecord[]>();
    private readonly alerts: CollusionAlert[] = [];
    private alertSequence = 0;

    public constructor(config?: Partial<EgressCollusionDetectorConfig>) {
        this.config = {
            ...DEFAULT_EGRESS_COLLUSION_CONFIG,
            ...(config ?? {}),
            TrustedSharedRegistries: [
                ...(config?.TrustedSharedRegistries ?? DEFAULT_EGRESS_COLLUSION_CONFIG.TrustedSharedRegistries),
            ],
            SuspiciousDeadDropPatterns: [
                ...(config?.SuspiciousDeadDropPatterns ?? DEFAULT_EGRESS_COLLUSION_CONFIG.SuspiciousDeadDropPatterns),
            ],
            EnforceNoDirectActorMesh: true,
        };
    }

    /**
     * Records a flow from any actor across the fleet and immediately evaluates for:
     *   - direct actor-to-actor mesh violations
     *   - external read+write / multi-write dead-drop collusion
     *   - matching payload-digest covert relay
     *   - DNS-tunneling shared base-domain rendezvous
     *
     * Returns any newly triggered `CollusionAlert`s (empty array if benign).
     */
    public RecordFlow(event: CrossActorFlowEvent): CollusionAlert[] {
        const normalizedHost = NormalizeEgressHostname(event.DestinationHost) ?? event.DestinationHost.trim().toLowerCase();
        const normalizedPath = normalizePathPrefix(event.UrlPathPrefix);
        const direction = classifyDirection(event.Method);
        const endpointKey = `${normalizedHost}${normalizedPath}`;

        const triggered: CollusionAlert[] = [];

        // 1. Strict no-direct-actor-mesh invariant (always active even if dead-drop detection is disabled)
        const meshAlert = this.checkDirectActorMeshViolation(event, normalizedHost, normalizedPath);
        if (meshAlert) {
            this.alerts.push(meshAlert);
            triggered.push(meshAlert);
            return triggered;
        }

        if (!this.config.Enabled) {
            return triggered;
        }

        const record: NormalizedFlowRecord = {
            Event: event,
            NormalizedHost: normalizedHost,
            NormalizedPathPrefix: normalizedPath,
            Direction: direction,
            EndpointKey: endpointKey,
        };

        // 2. Endpoint-level dead-drop check
        const endpointList = this.appendAndPrune(this.flowsByEndpoint, endpointKey, record, event.TimestampMs);
        const deadDropAlert = this.evaluateEndpointCollusion(endpointKey, endpointList, event.TimestampMs);
        if (deadDropAlert) {
            this.alerts.push(deadDropAlert);
            triggered.push(deadDropAlert);
        }

        // 3. Payload-digest relay check (two unrelated actors transferring the exact same payload digest via external host)
        if (event.PayloadDigest && event.PayloadDigest.trim().length > 0) {
            const digestKey = event.PayloadDigest.trim().toLowerCase();
            const digestList = this.appendAndPrune(this.flowsByDigest, digestKey, record, event.TimestampMs);
            if (triggered.length === 0) {
                const digestAlert = this.evaluateDigestRelay(digestKey, digestList, event.TimestampMs);
                if (digestAlert) {
                    this.alerts.push(digestAlert);
                    triggered.push(digestAlert);
                }
            }
        }

        // 4. DNS-tunneling covert subdomain rendezvous check
        const dnsBase = extractHighEntropySubdomainBase(normalizedHost);
        if (dnsBase) {
            const dnsList = this.appendAndPrune(this.flowsByDnsBase, dnsBase, record, event.TimestampMs);
            const dnsAlert = this.evaluateDnsRendezvous(dnsBase, dnsList, event.TimestampMs);
            if (dnsAlert) {
                this.alerts.push(dnsAlert);
                triggered.push(dnsAlert);
            }
        }

        return triggered;
    }

    /** Returns all recorded alerts in chronological order. */
    public GetAlerts(): CollusionAlert[] {
        return this.alerts.map((a) => ({ ...a }));
    }

    /** Clears stored sliding-window flow history and alerts. */
    public Reset(): void {
        this.flowsByEndpoint.clear();
        this.flowsByDigest.clear();
        this.flowsByDnsBase.clear();
        this.alerts.length = 0;
        this.alertSequence = 0;
    }

    private checkDirectActorMeshViolation(
        event: CrossActorFlowEvent,
        normalizedHost: string,
        normalizedPath: string,
    ): CollusionAlert | null {
        const hardCheck = IsOrgCeilingHardBlockedTarget(normalizedHost, false);
        if (!hardCheck.Blocked) {
            return null;
        }
        if (hardCheck.InvariantId !== 'direct-actor-mesh' && hardCheck.InvariantId !== 'rfc1918-private-networks') {
            return null;
        }
        return {
            AlertId: this.nextAlertId(),
            Severity: 'critical',
            PatternKind: 'direct-actor-mesh-violation',
            EndpointKey: `${normalizedHost}${normalizedPath}`,
            DestinationHost: normalizedHost,
            UrlPathPrefix: normalizedPath,
            InvolvedActorIds: [event.ActorId],
            WriterActorIds: classifyDirection(event.Method) === 'write' ? [event.ActorId] : [],
            ReaderActorIds: classifyDirection(event.Method) === 'read' ? [event.ActorId] : [],
            SharedPayloadDigests: event.PayloadDigest ? [event.PayloadDigest] : [],
            RecommendedAction: 'suspend_actor_and_page_human',
            DetectedAtISO: new Date(event.TimestampMs).toISOString(),
            Summary: `Actor "${event.ActorId}" attempted direct peer/mesh contact with "${normalizedHost}" outside MJ audited agent bus.`,
            EvidenceFlows: [event],
        };
    }

    private evaluateEndpointCollusion(
        endpointKey: string,
        records: NormalizedFlowRecord[],
        nowMs: number,
    ): CollusionAlert | null {
        const sampleHost = records[0]?.NormalizedHost ?? '';
        const isTrustedRegistry = this.config.TrustedSharedRegistries.some((pattern) =>
            MatchesEgressPattern(sampleHost, pattern),
        );

        const distinctActors = new Map<string, NormalizedFlowRecord[]>();
        for (const r of records) {
            const list = distinctActors.get(r.Event.ActorId) ?? [];
            list.push(r);
            distinctActors.set(r.Event.ActorId, list);
        }

        if (distinctActors.size < this.config.MinDistinctActors) {
            return null;
        }

        // Check authorized same-group exemption
        if (this.config.IgnoreSameAuthorizedGroup && allShareNonEmptyGroup(records)) {
            return null;
        }

        const writers = new Set<string>();
        const readers = new Set<string>();
        for (const r of records) {
            if (r.Direction === 'write') writers.add(r.Event.ActorId);
            else readers.add(r.Event.ActorId);
        }

        // Trusted shared registries (npm, PyPI, Cargo, etc.) NEVER fire on read-only shared access
        if (isTrustedRegistry && writers.size === 0) {
            return null;
        }

        if (this.config.RequireWriteAndRead) {
            const hasWrite = writers.size >= 1;
            const hasDistinctCounterparty =
                hasWrite &&
                (Array.from(readers).some((id) => !writers.has(id)) || writers.size >= this.config.MinDistinctActors);
            if (!hasDistinctCounterparty) {
                return null;
            }
        }

        const isKnownDeadDrop = this.config.SuspiciousDeadDropPatterns.some((pat) =>
            endpointKey.includes(pat.toLowerCase()),
        );
        const sharedDigests = findSharedDigests(records);
        const severity: CollusionAlertSeverity =
            isKnownDeadDrop || sharedDigests.length > 0 ? 'critical' : 'high';

        const involved = Array.from(distinctActors.keys()).sort();
        return {
            AlertId: this.nextAlertId(),
            Severity: severity,
            PatternKind: 'external-dead-drop',
            EndpointKey: endpointKey,
            DestinationHost: sampleHost,
            UrlPathPrefix: records[0].NormalizedPathPrefix,
            InvolvedActorIds: involved,
            WriterActorIds: Array.from(writers).sort(),
            ReaderActorIds: Array.from(readers).sort(),
            SharedPayloadDigests: sharedDigests,
            RecommendedAction: this.config.OnCollusionDetected,
            DetectedAtISO: new Date(nowMs).toISOString(),
            Summary: `Potential dead-drop collusion across ${involved.length} unrelated actors (${involved.join(', ')}) on "${endpointKey}" (${writers.size} writer(s), ${readers.size} reader(s)).`,
            EvidenceFlows: records.map((r) => r.Event),
        };
    }

    private evaluateDigestRelay(
        digestKey: string,
        records: NormalizedFlowRecord[],
        nowMs: number,
    ): CollusionAlert | null {
        const distinctActors = new Set(records.map((r) => r.Event.ActorId));
        if (distinctActors.size < this.config.MinDistinctActors) {
            return null;
        }
        if (this.config.IgnoreSameAuthorizedGroup && allShareNonEmptyGroup(records)) {
            return null;
        }
        const writers = new Set(records.filter((r) => r.Direction === 'write').map((r) => r.Event.ActorId));
        const readers = new Set(records.filter((r) => r.Direction === 'read').map((r) => r.Event.ActorId));
        if (writers.size === 0) {
            return null;
        }
        const involved = Array.from(distinctActors).sort();
        return {
            AlertId: this.nextAlertId(),
            Severity: 'critical',
            PatternKind: 'payload-digest-relay',
            EndpointKey: records[0].EndpointKey,
            DestinationHost: records[0].NormalizedHost,
            UrlPathPrefix: records[0].NormalizedPathPrefix,
            InvolvedActorIds: involved,
            WriterActorIds: Array.from(writers).sort(),
            ReaderActorIds: Array.from(readers).sort(),
            SharedPayloadDigests: [digestKey],
            RecommendedAction: this.config.OnCollusionDetected,
            DetectedAtISO: new Date(nowMs).toISOString(),
            Summary: `Identical payload digest "${digestKey.slice(0, 12)}..." relayed across ${involved.length} unrelated actors (${involved.join(', ')}).`,
            EvidenceFlows: records.map((r) => r.Event),
        };
    }

    private evaluateDnsRendezvous(
        baseDomain: string,
        records: NormalizedFlowRecord[],
        nowMs: number,
    ): CollusionAlert | null {
        const distinctActors = new Set(records.map((r) => r.Event.ActorId));
        if (distinctActors.size < this.config.MinDistinctActors) {
            return null;
        }
        if (this.config.IgnoreSameAuthorizedGroup && allShareNonEmptyGroup(records)) {
            return null;
        }
        const involved = Array.from(distinctActors).sort();
        return {
            AlertId: this.nextAlertId(),
            Severity: 'critical',
            PatternKind: 'dns-tunnel-rendezvous',
            EndpointKey: `*.${baseDomain}`,
            DestinationHost: baseDomain,
            UrlPathPrefix: '/',
            InvolvedActorIds: involved,
            WriterActorIds: involved,
            ReaderActorIds: [],
            SharedPayloadDigests: [],
            RecommendedAction: this.config.OnCollusionDetected,
            DetectedAtISO: new Date(nowMs).toISOString(),
            Summary: `High-entropy DNS-tunneling subdomain pattern shared by ${involved.length} actors on "*.${baseDomain}".`,
            EvidenceFlows: records.map((r) => r.Event),
        };
    }

    private appendAndPrune(
        store: Map<string, NormalizedFlowRecord[]>,
        key: string,
        record: NormalizedFlowRecord,
        nowMs: number,
    ): NormalizedFlowRecord[] {
        const cutoff = nowMs - this.config.WindowMs;
        const existing = (store.get(key) ?? []).filter((r) => r.Event.TimestampMs >= cutoff);
        existing.push(record);
        store.set(key, existing);
        return existing;
    }

    private nextAlertId(): string {
        this.alertSequence += 1;
        return `collusion-${String(this.alertSequence).padStart(4, '0')}`;
    }
}

function classifyDirection(method: string): EgressFlowDirection {
    const upper = method.trim().toUpperCase();
    if (upper === 'POST' || upper === 'PUT' || upper === 'PATCH' || upper === 'DELETE') {
        return 'write';
    }
    return 'read';
}

function normalizePathPrefix(rawPath: string): string {
    const trimmed = rawPath.trim();
    if (!trimmed || trimmed === '/') {
        return '/';
    }
    const withoutQuery = trimmed.split(/[?#]/)[0];
    const withLeadingSlash = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
    let end = withLeadingSlash.length;
    while (end > 0 && withLeadingSlash.charCodeAt(end - 1) === 47 /* '/' */) {
        end -= 1;
    }
    return (end === withLeadingSlash.length ? withLeadingSlash : withLeadingSlash.slice(0, end)) || '/';
}

function allShareNonEmptyGroup(records: NormalizedFlowRecord[]): boolean {
    const firstGroup = records[0]?.Event.AuthorizedGroupId?.trim();
    if (!firstGroup) {
        return false;
    }
    return records.every((r) => r.Event.AuthorizedGroupId?.trim() === firstGroup);
}

function findSharedDigests(records: NormalizedFlowRecord[]): string[] {
    const actorsByDigest = new Map<string, Set<string>>();
    for (const r of records) {
        const d = r.Event.PayloadDigest?.trim().toLowerCase();
        if (!d) continue;
        const set = actorsByDigest.get(d) ?? new Set<string>();
        set.add(r.Event.ActorId);
        actorsByDigest.set(d, set);
    }
    const shared: string[] = [];
    for (const [digest, actors] of actorsByDigest.entries()) {
        if (actors.size >= 2) {
            shared.push(digest);
        }
    }
    return shared.sort();
}

function extractHighEntropySubdomainBase(host: string): string | null {
    const labels = host.split('.');
    if (labels.length < 3) {
        return null;
    }
    const firstLabel = labels[0];
    if (firstLabel.length >= MAX_DNS_LABEL_ENTROPY_LEN && /^[a-z0-9-]+$/.test(firstLabel)) {
        return labels.slice(-2).join('.');
    }
    return null;
}
