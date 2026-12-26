import { ChatResult, type ChatMessage } from '@memberjunction/ai';
import type { AIPromptParams, AIPromptPIIPolicyConfig } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJAIConfigurationEntity, MJAIPromptEntity } from '@memberjunction/core-entities';
import { MJGlobal, NormalizeUUID, RequiresSubclass, UserScopedCacheKey, UUIDsEqual } from '@memberjunction/global';
import {
    type IPIIRedactionOperator, type PIIDetectResult, type PIIOperatorConfig,
    PIIProtectionEngine, PIIStreamingRehydrator, PIIVault, type PIIVendorTrustTier,
    ApplyPreparedStructuredScrub, PrepareStructuredScrub, type StructuredScrubResult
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
    'provider' | 'conversationId' | 'cancellationToken'> & { prompt?: Pick<MJAIPromptEntity, 'RedactionModeID'> };
type Configuration = Pick<MJAIConfigurationEntity, 'DefaultRedactionModeID'>;

export type ResolvedAIPromptPIIPolicy = { Active: false } | {
    Active: true;
    Config: AIPromptPIIPolicyConfig;
    Mode: 'Redact' | 'Pseudonymize' | 'BlockOnDetect';
    Plugin?: ResolvedPIIEgressMode;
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

/** Synchronous so even an INSERT queued before credential resolution can withhold sensitive fields. */
export function ConfiguredPIIPolicy(params: PolicyParams, prompt = params.prompt, configuration?: Configuration): AIPromptPIIPolicyConfig | null {
    const runtime = typeof params.piiPolicy === 'string' ? { Mode: params.piiPolicy } : params.piiPolicy;
    if (runtime?.Mode === 'Off') return null;
    if (runtime?.Mode || runtime?.RedactionModeID != null) return runtime;
    const id = prompt?.RedactionModeID ?? params.agent?.RedactionModeID ??
        (params.agentId ? AIEngine.Instance.GetAgentByID?.(params.agentId)?.RedactionModeID : null) ??
        (configuration ?? (params.configurationId
            ? AIEngine.Instance.ConfigurationsByID?.get(NormalizeUUID(params.configurationId))
            : undefined))?.DefaultRedactionModeID;
    return id == null ? null : { ...runtime, RedactionModeID: id };
}

export async function ResolveAIPromptPIIPolicy(params: PolicyParams, prompt = params.prompt,
    configuration?: Configuration, service?: BasePIIEgressService | null,
    tier?: PIIVendorTrustTier): Promise<ResolvedAIPromptPIIPolicy> {
    if (params.piiPolicy === 'Off' || (typeof params.piiPolicy === 'object' && params.piiPolicy?.Mode === 'Off')) {
        return { Active: false };
    }
    const bridge = service === undefined ? BasePIIEgressService.ResolveService() : service;
    if (bridge?.IsInsidePIIDecisionCall?.()) return { Active: false };
    const config = ConfiguredPIIPolicy(params, prompt, configuration);
    if (!config) return { Active: false };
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
        if (bypass) return { Active: false };
        const mode = config.Mode === 'BlockOnDetect' ? config.Mode : plugin.IsReversible ? 'Pseudonymize' : 'Redact';
        return { Active: true, Config: config, Mode: mode, Plugin: plugin };
    }
    if (bypass || !config.Mode || config.Mode === 'Off') return { Active: false };
    return { Active: true, Config: config, Mode: config.Mode };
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
        private readonly engine: PIIProtectionEngine,
        private readonly service: BasePIIEgressService | null,
        private readonly context: PIIEgressVaultContext,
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
            const engine = await service?.ResolveEngine?.(context) ?? new PIIProtectionEngine();
            const vault = policy.Mode === 'Pseudonymize'
                ? await service?.GetOrCreateVault?.(context) ?? localVault(context) : undefined;
            if (vault && (vault.IsExpired() || !UUIDsEqual(vault.OwnerUserID, context.ContextUser?.ID) ||
                !UUIDsEqual(vault.ConversationID, context.ConversationID))) throw new PIIEgressError();
            return new PIIEgressInterceptor(policy, engine, service, context, vault, params.cancellationToken);
        } catch {
            throw new PIIEgressError();
        }
    }

    public get BlockOnDetect(): boolean { return this.policy.Mode === 'BlockOnDetect'; }

    public async ScrubStructured<T>(payload: T, audit = false): Promise<StructuredScrubResult<T>> {
        try {
            const { Config, Plugin, Mode } = this.policy;
            const registry = this.engine.GetOperatorRegistry().Clone();
            if (Plugin) registry.Register(Plugin.Operator);
            const prepared = PrepareStructuredScrub(payload, {
                Profile: Config.Profile, ScoreThreshold: Config.ScoreThreshold, EntityTypes: Config.EntityTypes,
                EnableStage2: Config.EnableStage2, AllowList: Config.AllowList, Signal: this.signal,
                Stage2FailureMode: this.BlockOnDetect ? 'FailClosed' : Config.Stage2FailureMode,
                Mode: Plugin?.OperatorName ?? (Mode === 'Pseudonymize' ? 'pseudonymize' : 'redact'),
                OperatorConfig: Plugin?.Config, SkipUUIDValues: true
            });
            if (prepared.HasTruncation) throw new PIIEgressError();
            const detect = () => this.engine.DetectBatch(prepared.BatchTexts, prepared.BatchOptions);
            const detections = prepared.BatchTexts.length
                ? await (this.service?.RunInContext?.(this.context, detect) ?? detect()) : [];
            if (detections.length !== prepared.BatchTexts.length) throw new PIIEgressError();
            const apply = (vault?: PIIVault) => {
                const result = ApplyPreparedStructuredScrub(prepared, detections, registry, { Vault: vault });
                if (result.Truncated || (result.Stage2Degraded && (this.BlockOnDetect || Config.Stage2FailureMode === 'FailClosed'))) {
                    throw new PIIEgressError();
                }
                return result;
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
        this.auditMessages = SerializePIIAuditMessages(result.Messages);
        return result;
    }

    public CreateStreamingRehydrator(): PIIStreamingRehydrator | undefined {
        return this.vault && new PIIStreamingRehydrator(this.vault, { UnknownTokenBehavior: this.unknownTokenBehavior });
    }

    private get unknownTokenBehavior() {
        return this.policy.Config.UnknownTokenBehavior ?? this.policy.Plugin?.Config.UnknownTokenBehavior;
    }

    public async Complete(result: ChatResult): Promise<ChatResult> {
        await CapturePIIAudit(result, this.auditMessages, this);
        if (this.vault && result.success) {
            const restoreTools = this.policy.Config.RehydrateToolArguments === true && !!this.context.ContextUser?.ID &&
                UUIDsEqual(this.context.ContextUser.ID, this.vault.OwnerUserID);
            RehydrateCompletion(result, this.vault, restoreTools, this.unknownTokenBehavior);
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
