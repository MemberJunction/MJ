import { ChatResult, type ChatMessage } from '@memberjunction/ai';
import type { AIPromptParams, AIPromptPIIPolicyConfig, MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIConfigurationEntity, MJAIPromptEntity } from '@memberjunction/core-entities';
import { MJGlobal, NormalizeUUID, RequiresSubclass, UserScopedCacheKey, UUIDsEqual } from '@memberjunction/global';
import {
    type IPIIRedactionOperator, type PIIDetectOptions, type PIIDetectResult, type PIIEntityType,
    type PIIOperatorConfig, type PIIOperatorType, PIIProtectionEngine, type PIIRedactionOperatorRegistry,
    type PIISpan, PIIStreamingRehydrator, PIIVault, type PIIVendorTrustTier,
    ApplyPreparedStructuredScrub, PrepareStructuredScrub, type StructuredScalarContext, type StructuredScrubResult
} from '@memberjunction/pii-protection';
import { CapturePIIAudit, RehydrateCompletion, ScrubOutboundChatMessages, SerializePIIAuditMessages } from './PIIPromptMessages.js';

export interface PIIEgressResolveContext {
    ContextUser?: UserInfo;
    Provider?: IMetadataProvider;
}

export interface PIIEgressVaultContext extends PIIEgressResolveContext {
    ConversationID?: string;
    VaultID?: string;
}

export interface ResolvedPIIEgressMode {
    OperatorName: string;
    Operator: IPIIRedactionOperator;
    IsReversible: boolean;
    Config: Partial<Omit<PIIOperatorConfig, 'Type'>> & Pick<AIPromptPIIPolicyConfig, 'UnknownTokenBehavior'>;
}

/** The platform implementation imports ai-prompts. Keep the reverse dependency optional. */
@RequiresSubclass()
export abstract class BasePIIEgressService {
    public static ResolveService(): BasePIIEgressService | null {
        const factory = MJGlobal.Instance.ClassFactory;
        const key = 'MJPIIEgressService';
        return factory.GetRegistration(BasePIIEgressService, key)
            ? factory.CreateInstance<BasePIIEgressService>(BasePIIEgressService, key)
            : null;
    }

    public ResolveRedactionMode?(redactionModeId: string, context: PIIEgressResolveContext): Promise<ResolvedPIIEgressMode | null>;
    public GetOrCreateVault?(context: PIIEgressVaultContext): Promise<PIIVault>;
    public PersistVault?(vault: PIIVault, context: PIIEgressVaultContext): Promise<void>;
    /** Commit a prepared transformation atomically, replaying only token assignment on a write conflict. */
    public ApplyWithVault?<T>(vault: PIIVault, context: PIIEgressVaultContext, apply: (current: PIIVault) => T): Promise<T>;
    public IsInsidePIIDecisionCall?(): boolean;
    public ResolveEngine?(context: PIIEgressResolveContext): Promise<PIIProtectionEngine | null>;
    /** Bind the user and provider for Stage-2 decision models without mutating a shared engine. */
    public RunInContext?<T>(context: PIIEgressResolveContext, work: () => Promise<T>): Promise<T>;
}

type PolicyParams = Pick<AIPromptParams, 'piiPolicy' | 'agentId' | 'agent' | 'configurationId' | 'contextUser' |
    'provider' | 'conversationId' | 'cancellationToken' | 'childPrompts' | 'controlFlowToolNames'> & { prompt?: Pick<MJAIPromptEntity, 'RedactionModeID'> };
type Configuration = Pick<MJAIConfigurationEntity, 'DefaultRedactionModeID'>;

export type ResolvedAIPromptPIIPolicy = { Active: false } | {
    Active: true;
    Config: AIPromptPIIPolicyConfig;
    Mode: 'Redact' | 'Pseudonymize' | 'BlockOnDetect';
    Plugin?: ResolvedPIIEgressMode;
    /** A trusted model still needs the conversation's reversible mapping for its reply. */
    SkipOutboundScrubbing?: boolean;
};

export class PIIEgressError extends Error {
    public constructor() {
        super('PII egress policy could not be applied.');
        this.name = 'PIIEgressError';
    }
}

function isLoopback(value: string): boolean {
    try {
        const host = new URL(value.includes('://') ? value : 'http://' + value).hostname;
        return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
    } catch {
        return false;
    }
}

/** BAA coverage requires an explicit attestation. Unrecognized deployments are public. */
export function ClassifyLLMTrustTier(driverClass: string, vendorName = '', modelName = '',
    explicitTier?: PIIVendorTrustTier): PIIVendorTrustTier {
    if (explicitTier) return explicitTier;
    const names = [driverClass, vendorName, modelName].map(value => value.trim());
    if (/^(llamacpp|ollama|lmstudio|local|web)llm$/i.test(names[0]) || names.some(isLoopback)) return 'Local';
    if (/^(bedrock|vertex|azureopenai)llm$/i.test(names[0]) ||
        names.some(name => /^(vpc[ _-]?private|private[ _-]?vpc)$/i.test(name))) return 'VPC_Private';
    return 'Public_Cloud';
}

/** The agent-specific templates precede the shared system prompt, in rendering order. */
export function* ChildPromptsDepthFirst(children: AIPromptParams['childPrompts']): Generator<MJAIPromptEntityExtended> {
    for (const { childPrompt } of children ?? []) {
        if (childPrompt.prompt) yield childPrompt.prompt;
        yield* ChildPromptsDepthFirst(childPrompt.childPrompts);
    }
}

type FieldReadableEntity = {
    IsFieldReadableByActiveUser?: (fieldName: string) => boolean;
};

type RedactionModeSource = FieldReadableEntity & {
    RedactionModeID?: string | null;
};

type DefaultRedactionModeSource = FieldReadableEntity & {
    DefaultRedactionModeID?: string | null;
};

function canReadField(entity: FieldReadableEntity | null | undefined, fieldName: string): boolean {
    if (!entity) return false;
    return typeof entity.IsFieldReadableByActiveUser === 'function'
        ? entity.IsFieldReadableByActiveUser(fieldName)
        : true;
}

/**
 * Reads `RedactionModeID` without triggering a `FieldSecurityError` when Field-Level Security
 * denies the entity's active user read access to that column. When denied and a server-readable
 * fallback entity (e.g. from `AIEngine.Instance`) is available, reads the policy from the
 * fallback so PII egress protection still applies internally in server memory without leaking
 * the restricted field value to the caller.
 */
export function ReadRedactionModeID<T extends RedactionModeSource>(
    entity: T | null | undefined,
    fallback?: () => RedactionModeSource | null | undefined
): string | null | undefined {
    if (!entity) return undefined;
    if (canReadField(entity, 'RedactionModeID')) {
        return entity.RedactionModeID;
    }
    const cached = fallback?.();
    if (cached && cached !== entity && canReadField(cached, 'RedactionModeID')) {
        return cached.RedactionModeID;
    }
    return undefined;
}

/** FLS-safe counterpart of {@link ReadRedactionModeID} for `AIConfiguration.DefaultRedactionModeID`. */
export function ReadDefaultRedactionModeID<T extends DefaultRedactionModeSource>(
    entity: T | null | undefined,
    fallback?: () => DefaultRedactionModeSource | null | undefined
): string | null | undefined {
    if (!entity) return undefined;
    if (canReadField(entity, 'DefaultRedactionModeID')) {
        return entity.DefaultRedactionModeID;
    }
    const cached = fallback?.();
    if (cached && cached !== entity && canReadField(cached, 'DefaultRedactionModeID')) {
        return cached.DefaultRedactionModeID;
    }
    return undefined;
}

function promptMode(params: PolicyParams, prompt?: PolicyParams['prompt']): string | null | undefined {
    for (const child of ChildPromptsDepthFirst(params.childPrompts)) {
        const mode = ReadRedactionModeID(child);
        if (mode != null) return mode;
    }
    return ReadRedactionModeID(prompt);
}

/** Validate even if a higher-priority mode exists. A stale configuration must never silently disable protection. */
function configurationMode(id?: string, configuration?: Configuration): string | null | undefined {
    if (!id?.trim()) return ReadDefaultRedactionModeID(configuration);
    try {
        const chain = AIEngine.Instance.GetConfigurationChain(id.trim());
        // The engine stops at a missing parent, leaving the final row's ParentID unresolved.
        if (chain.length && !chain.at(-1)?.ParentID) {
            const direct = ReadDefaultRedactionModeID(configuration);
            if (direct != null) return direct;
            for (const row of chain) {
                const mode = ReadDefaultRedactionModeID(row);
                if (mode != null) return mode;
            }
            return undefined;
        }
    } catch {
        // Invalid hierarchies and unresolved IDs share a safe, non-retryable failure.
    }
    throw new PIIEgressError();
}

/** Synchronous so even an INSERT queued before credential resolution can withhold sensitive fields. */
export function ConfiguredPIIPolicy(params: PolicyParams, prompt = params.prompt, configuration?: Configuration): AIPromptPIIPolicyConfig | null {
    const fallback = configurationMode(params.configurationId, configuration);
    const runtime = typeof params.piiPolicy === 'string' ? { Mode: params.piiPolicy } : params.piiPolicy;
    if (runtime?.Mode === 'Off') return null;
    if (runtime?.Mode || runtime?.RedactionModeID != null) return runtime;
    const engineAgent = () => (params.agentId ? AIEngine.Instance.GetAgentByID?.(params.agentId) : undefined);
    const agentMode = ReadRedactionModeID(params.agent, engineAgent) ?? ReadRedactionModeID(engineAgent());
    const id = promptMode(params, prompt) ?? agentMode ?? fallback;
    return id == null ? null : { ...runtime, RedactionModeID: id };
}

export async function ResolveAIPromptPIIPolicy(params: PolicyParams, prompt = params.prompt,
    configuration?: Configuration, service?: BasePIIEgressService | null,
    tier?: PIIVendorTrustTier): Promise<ResolvedAIPromptPIIPolicy> {
    const config = ConfiguredPIIPolicy(params, prompt, configuration);
    if (!config) return { Active: false };
    const bridge = service === undefined ? BasePIIEgressService.ResolveService() : service;
    if (bridge?.IsInsidePIIDecisionCall?.()) return { Active: false };
    const threshold = config.ScoreThreshold;
    if (threshold !== undefined && (!Number.isFinite(threshold) || threshold < 0 || threshold > 1)) {
        throw new RangeError('ScoreThreshold must be a finite number between 0 and 1.');
    }
    const bypass = tier && config.BypassForTrustTiers?.includes(config.VendorTrustTier ?? tier);
    if (config.RedactionModeID != null) {
        const plugin = await bridge?.ResolveRedactionMode?.(config.RedactionModeID, {
            ContextUser: params.contextUser, Provider: params.provider
        });
        if (!plugin) throw new PIIEgressError();
        if (bypass && !plugin.IsReversible) return { Active: false };
        const mode = !bypass && config.Mode === 'BlockOnDetect' ? config.Mode : plugin.IsReversible ? 'Pseudonymize' : 'Redact';
        return { Active: true, Config: config, Mode: mode, Plugin: plugin, SkipOutboundScrubbing: bypass };
    }
    if (!config.Mode || config.Mode === 'Off' || (bypass && config.Mode !== 'Pseudonymize')) return { Active: false };
    return { Active: true, Config: config, Mode: config.Mode, SkipOutboundScrubbing: bypass };
}

// Match the platform's one-hour conversation lifetime, including when the bridge is absent.
const VAULT_TTL_MS = 60 * 60 * 1000;
const fallbackVaults = new WeakMap<object, Map<string, PIIVault>>();
const defaultScope = {};

function localVault(context: PIIEgressVaultContext): PIIVault {
    const { ContextUser, Provider, ConversationID, VaultID } = context;
    const create = () => new PIIVault({ OwnerUserID: ContextUser?.ID, ConversationID, VaultID, TTLMs: VAULT_TTL_MS });
    const key = UserScopedCacheKey(ContextUser?.ID, JSON.stringify([NormalizeUUID(ConversationID), NormalizeUUID(VaultID)]));
    if (!key || (!ConversationID && !VaultID)) return create();
    const scope = Provider ?? defaultScope;
    const entries = fallbackVaults.get(scope) ?? new Map<string, PIIVault>();
    fallbackVaults.set(scope, entries);
    const existing = entries.get(key);
    if (existing && !existing.IsExpired()) return existing;
    const vault = create();
    entries.set(key, vault);
    setTimeout(() => {
        if (entries.get(key) === vault) entries.delete(key);
    }, VAULT_TTL_MS).unref();
    return vault;
}

export interface PIIProseTokenSlice {
    Start: number;
    End: number;
    Value: string;
}

export interface PIIProseContextDoc {
    Source: string;
    ContextText: string;
    ProseTokens: readonly PIIProseTokenSlice[];
    ScrubbedProseValues: string[];
}

function applyProseSpans(
    text: string,
    spans: readonly PIISpan[],
    operatorName: PIIOperatorType,
    operatorConfig: Partial<Omit<PIIOperatorConfig, 'Type'>> | undefined,
    registry: PIIRedactionOperatorRegistry,
    vault: PIIVault | undefined,
    entityCounts: Partial<Record<PIIEntityType, number>>
): { Scrubbed: string; Count: number } {
    if (spans.length === 0) return { Scrubbed: text, Count: 0 };
    const sorted = [...spans].sort((a, b) => a.Start - b.Start);
    const operator = registry.Resolve(operatorName);
    const config: PIIOperatorConfig = operatorConfig ? { ...operatorConfig, Type: operatorName } : { Type: operatorName };
    const parts: string[] = [];
    let cursor = 0;
    let count = 0;
    for (const span of sorted) {
        if (span.Start < cursor || span.End > text.length || span.End <= span.Start) continue;
        parts.push(text.slice(cursor, span.Start));
        const originalValue = text.slice(span.Start, span.End);
        parts.push(operator.Apply({
            OriginalValue: originalValue,
            EntityType: span.EntityType,
            Span: span,
            Config: config,
            Vault: vault
        }));
        entityCounts[span.EntityType] = (entityCounts[span.EntityType] ?? 0) + 1;
        count++;
        cursor = span.End;
    }
    parts.push(text.slice(cursor));
    return { Scrubbed: parts.join(''), Count: count };
}

export interface PIIOutboundResult {
    Messages: ChatMessage[];
    Blocked: boolean;
    FindingsCount: number;
    EntityCounts: PIIDetectResult['EntityCounts'];
}

/** A single execution attempt, shared with its tools-stripped retry. Never shared between callers. */
export class PIIEgressInterceptor {
    private auditMessages = '[]';

    private constructor(
        private readonly policy: Extract<ResolvedAIPromptPIIPolicy, { Active: true }>,
        private readonly engine: PIIProtectionEngine | undefined,
        private readonly service: BasePIIEgressService | null,
        private readonly context: PIIEgressVaultContext,
        private readonly controlTools: ReadonlySet<string>,
        private vault?: PIIVault,
        private readonly signal?: AbortSignal
    ) {}

    public static async Create(params: PolicyParams, prompt = params.prompt, tier?: PIIVendorTrustTier,
        service = BasePIIEgressService.ResolveService()): Promise<PIIEgressInterceptor | null> {
        try {
            const policy = await ResolveAIPromptPIIPolicy(params, prompt, undefined, service, tier);
            if (!policy.Active) return null;
            const context: PIIEgressVaultContext = {
                ContextUser: params.contextUser, Provider: params.provider,
                ConversationID: policy.Config.ConversationID ?? params.conversationId, VaultID: policy.Config.VaultID
            };
            const engine = policy.SkipOutboundScrubbing ? undefined : await service?.ResolveEngine?.(context) ?? new PIIProtectionEngine();
            const vault = policy.Mode === 'Pseudonymize'
                ? await service?.GetOrCreateVault?.(context) ?? localVault(context) : undefined;
            if (vault && (vault.IsExpired() || !UUIDsEqual(vault.OwnerUserID, context.ContextUser?.ID) ||
                !UUIDsEqual(vault.ConversationID, context.ConversationID))) throw new PIIEgressError();
            return new PIIEgressInterceptor(policy, engine, service, context,
                new Set(params.controlFlowToolNames), vault, params.cancellationToken);
        } catch {
            throw new PIIEgressError();
        }
    }

    public get SkipOutboundScrubbing(): boolean { return this.policy.SkipOutboundScrubbing === true; }

    public get BlockOnDetect(): boolean { return this.policy.Mode === 'BlockOnDetect'; }

    public async ScrubStructured<T>(payload: T, audit = false,
        contexts?: WeakMap<object, readonly StructuredScalarContext[]>,
        proseDocs?: readonly PIIProseContextDoc[]): Promise<StructuredScrubResult<T>> {
        try {
            const { Config, Plugin, Mode } = this.policy;
            const engine = this.engine;
            if (!engine) throw new PIIEgressError();
            const registry = engine.GetOperatorRegistry().Clone();
            if (Plugin) registry.Register(Plugin.Operator);
            const operatorName: PIIOperatorType = Plugin?.OperatorName ?? (Mode === 'Pseudonymize' ? 'pseudonymize' : 'redact');
            const baseDetectOptions: PIIDetectOptions = {
                Profile: Config.Profile, ScoreThreshold: Config.ScoreThreshold, EntityTypes: Config.EntityTypes,
                EnableStage2: Config.EnableStage2, AllowList: Config.AllowList, Signal: this.signal,
                Stage2FailureMode: this.BlockOnDetect ? 'FailClosed' : Config.Stage2FailureMode
            };
            const prepared = PrepareStructuredScrub(payload, {
                ...baseDetectOptions,
                Mode: operatorName,
                OperatorConfig: Plugin?.Config, SkipUUIDValues: true
            }, '', contexts);
            if (prepared.HasTruncation) throw new PIIEgressError();
            const docs = proseDocs ?? [];
            const allTexts = docs.length ? [...prepared.BatchTexts, ...docs.map(doc => doc.ContextText)] : prepared.BatchTexts;
            const allOptions = docs.length
                ? [...prepared.BatchOptions, ...docs.map(() => baseDetectOptions)]
                : prepared.BatchOptions;
            const detect = () => engine.DetectBatch(allTexts, allOptions, this.BlockOnDetect);
            const detections = allTexts.length
                ? await (this.service?.RunInContext?.(this.context, detect) ?? detect()) : [];
            if (detections.length !== allTexts.length) throw new PIIEgressError();
            const structuredDetections = docs.length ? detections.slice(0, prepared.BatchTexts.length) : detections;
            const proseDetections = docs.length ? detections.slice(prepared.BatchTexts.length) : [];
            const apply = (vault?: PIIVault): StructuredScrubResult<T> => {
                if (vault) {
                    // Reserve every pre-existing placeholder across ALL messages, JSON strings/keys,
                    // and original unmasked prose before assigning any new vault tokens (S-2).
                    for (const text of prepared.BatchTexts) vault.ReserveTokens(text);
                    for (const doc of docs) vault.ReserveTokens(doc.Source);
                }
                const result = ApplyPreparedStructuredScrub(prepared, structuredDetections, registry, { Vault: vault });
                let extraRedactions = 0;
                let stage2Used = result.Stage2Used;
                let stage2Degraded = result.Stage2Degraded;
                const entityCounts: Partial<Record<PIIEntityType, number>> = { ...result.EntityCounts };
                for (let d = 0; d < docs.length; d++) {
                    const doc = docs[d];
                    const proseResult = proseDetections[d];
                    if (proseResult.Stage2Used) stage2Used = true;
                    if (proseResult.Stage2Degraded) stage2Degraded = true;
                    // Clip each span to every prose token it intersects so spans crossing a bracket
                    // or inline JSON (e.g., PEM blocks) never fail open (S-1).
                    const spansByToken: PIISpan[][] = doc.ProseTokens.map(() => []);
                    for (const span of proseResult.Spans) {
                        let intersectedProse = false;
                        for (let t = 0; t < doc.ProseTokens.length; t++) {
                            const token = doc.ProseTokens[t];
                            const clipStart = Math.max(span.Start, token.Start);
                            const clipEnd = Math.min(span.End, token.End);
                            if (clipEnd > clipStart) {
                                intersectedProse = true;
                                spansByToken[t].push({
                                    ...span,
                                    Start: clipStart - token.Start,
                                    End: clipEnd - token.Start
                                });
                            }
                        }
                        if (!intersectedProse && this.BlockOnDetect) {
                            // Never drop a detected span in BlockOnDetect even if it did not intersect prose.
                            entityCounts[span.EntityType] = (entityCounts[span.EntityType] ?? 0) + 1;
                            extraRedactions++;
                        }
                    }
                    doc.ScrubbedProseValues = doc.ProseTokens.map((token, t) => {
                        const applied = applyProseSpans(
                            token.Value, spansByToken[t], operatorName, Plugin?.Config, registry, vault, entityCounts
                        );
                        extraRedactions += applied.Count;
                        return applied.Scrubbed;
                    });
                }
                if (result.Truncated || (stage2Degraded && (this.BlockOnDetect || Config.Stage2FailureMode === 'FailClosed'))) {
                    throw new PIIEgressError();
                }
                if (docs.length === 0) return result;
                return {
                    ...result,
                    RedactionCount: result.RedactionCount + extraRedactions,
                    EntityCounts: entityCounts,
                    Stage2Used: stage2Used,
                    Stage2Degraded: stage2Degraded
                };
            };
            if (!this.vault) return apply();
            if (audit) return apply(PIIVault.FromSnapshot(this.vault.ExportSnapshot()));
            if (this.service?.ApplyWithVault) {
                return await this.service.ApplyWithVault(this.vault, this.context, current => {
                    this.vault = current;
                    return apply(current);
                });
            }
            const result = apply(this.vault);
            await this.service?.PersistVault?.(this.vault, this.context);
            return result;
        } catch {
            // Never propagate plugin exceptions, provider errors or sample text to prompt logs.
            throw new PIIEgressError();
        }
    }

    public async ScrubOutboundChatMessages(messages: ChatMessage[]): Promise<PIIOutboundResult> {
        const result = await ScrubOutboundChatMessages(messages, this);
        // Bypassed traffic keeps the protected run's withholding marker. Never snapshot the raw request.
        if (!this.SkipOutboundScrubbing) this.auditMessages = SerializePIIAuditMessages(result.Messages);
        return result;
    }

    public CreateStreamingRehydrator(): PIIStreamingRehydrator | undefined {
        return this.vault && new PIIStreamingRehydrator(this.vault, { UnknownTokenBehavior: this.unknownTokenBehavior });
    }

    private get unknownTokenBehavior() {
        return this.policy.Config.UnknownTokenBehavior ?? this.policy.Plugin?.Config.UnknownTokenBehavior;
    }

    public async Complete(result: ChatResult): Promise<ChatResult> {
        if (!this.SkipOutboundScrubbing) await CapturePIIAudit(result, this.auditMessages, this);
        if (this.vault && result.success) {
            const owner = !!this.context.ContextUser?.ID && UUIDsEqual(this.context.ContextUser.ID, this.vault.OwnerUserID);
            const restoreTool = (name: string) => owner &&
                (this.controlTools.has(name) || this.policy.Config.RehydrateToolArguments === true);
            RehydrateCompletion(result, this.vault, restoreTool, this.unknownTokenBehavior);
        }
        return result;
    }

    public static Failure(findings?: PIIOutboundResult): ChatResult {
        const result = new ChatResult(false, new Date(), new Date());
        result.statusText = 'PII_EGRESS_BLOCKED';
        result.errorMessage = findings ? JSON.stringify(findings.EntityCounts) : new PIIEgressError().message;
        result.data = { choices: [] };
        result.errorInfo = { severity: 'Fatal', canFailover: false, errorType: 'InvalidRequest' };
        return result;
    }
}
