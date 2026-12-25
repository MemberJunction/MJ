/**
 * Runtime LLM resolver for opt-in logprob replay self-healing and local
 * `VetoOnlySafetyGate` second-opinion scoring.
 *
 * Resolves a declarative {@link LogprobHealTarget} into a concrete `BaseLLM`
 * instance via MJ `ClassFactory` (supporting local `llama-server`, Ollama,
 * OpenAI-compatible servers, or any configured MJ `AI Model` in `AIEngine`)
 * with strict fail-soft semantics so misconfiguration never crashes a test run.
 */

import { UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { BaseLLM, GetAIAPIKey } from '@memberjunction/ai';
import type { AIAPIKeyResolver } from '@memberjunction/ai';
import { MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
import { AIEngine } from '@memberjunction/aiengine';
import type { LogprobHealProvider, LogprobHealTarget } from '../types/mj-params.js';

/** Default model name passed to unauthenticated local `llama-server` instances when no model name is specified. */
export const DEFAULT_LOCAL_LLAMACPP_MODEL = 'default';

/** Default OpenAI-compatible base URL for a local `llama-server` process. */
export const DEFAULT_LOCAL_LLAMACPP_ENDPOINT = 'http://127.0.0.1:8080/v1';

/** Default HTTP base URL for a local Ollama daemon. */
export const DEFAULT_LOCAL_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';

/** Default Ollama TCP port used to auto-detect Ollama endpoints. */
const OLLAMA_DEFAULT_PORT = '11434'; // Standard Ollama server port

/** Resolved local or MJ-configured LLM ready to hand to `LogprobHeal` or `VetoSafetyGate`. */
export interface ResolvedLogprobLLM {
    /** Concrete `BaseLLM` instance created via `ClassFactory`. */
    LLM: BaseLLM;
    /** Model identifier to pass in `ChatParams.model`. */
    Model: string;
    /** Provider selected to serve this model. */
    Provider: LogprobHealProvider;
    /** Short human-readable description for run logs. */
    Description: string;
}

/** Result returned by {@link ResolveLogprobLLM} (either a resolved instance or a non-fatal warning). */
export interface LogprobLLMResolutionResult {
    /** Resolved LLM + model when initialization succeeded. */
    Resolved?: ResolvedLogprobLLM;
    /** Actionable warning when resolution fell back (never throws). */
    Warning?: string;
}

/** Injectable dependencies for deterministic unit testing of {@link ResolveLogprobLLM}. */
export interface LogprobLLMResolverDeps {
    /** User context for `AIEngine.Instance.Config`. */
    ContextUser?: UserInfo;
    /** Optional per-run API key resolver (honored before env keys). */
    APIKeyResolver?: AIAPIKeyResolver;
    /** Process environment (defaults to `process.env`). */
    Env?: Record<string, string | undefined>;
    /** Factory override for unit tests (defaults to `MJGlobal.Instance.ClassFactory.CreateInstance`). */
    CreateInstance?: (driverClass: string, ...args: unknown[]) => BaseLLM | undefined;
    /** Model loader override for unit tests (defaults to `AIEngine.Instance`). */
    LoadModels?: () => Promise<readonly MJAIModelEntityExtended[]>;
}

/** True when `raw` is a syntactically valid `http://` or `https://` URL. */
export function IsValidHttpEndpoint(raw: string | undefined): boolean {
    if (!raw?.trim()) {
        return false;
    }
    try {
        const parsed = new URL(raw.trim());
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Normalize an HTTP endpoint URL for the target provider:
 * - For `llamacpp` / `openai`: appends `/v1` when the URL has no path (`/`).
 * - For `ollama`: strips trailing `/v1` or `/` because the Ollama SDK appends `/api/chat`.
 */
export function NormalizeLogprobEndpoint(endpoint: string, provider: LogprobHealProvider): string {
    const parsed = new URL(endpoint.trim());
    const cleanPath = parsed.pathname.replace(/\/+$/, '');

    if (provider === 'ollama') {
        const withoutV1 = cleanPath.replace(/\/v1$/i, '');
        return `${parsed.origin}${withoutV1}`;
    }

    if (provider === 'llamacpp' || provider === 'openai') {
        const finalPath = cleanPath === '' ? '/v1' : cleanPath;
        return `${parsed.origin}${finalPath}`;
    }

    return `${parsed.origin}${cleanPath}`;
}

/**
 * Infer the provider to use for a {@link LogprobHealTarget} when `Provider` is unset.
 *
 * Precedence:
 *   1. Explicit `target.Provider`
 *   2. Endpoint heuristic (`:11434` or `ollama` host without `/v1` → `'ollama'`; other URL → `'llamacpp'`)
 *   3. Named model with no endpoint → `'mj-model'` (falls back to local `llamacpp`/`ollama` if not in `AIEngine`)
 *   4. Environment defaults (`LLAMACPP_BASE_URL` / `LLAMACPP_PORT` → `'llamacpp'`, `OLLAMA_HOST` → `'ollama'`)
 *   5. Default local `'llamacpp'` (`http://127.0.0.1:8080/v1`)
 */
export function InferLogprobProvider(
    target: LogprobHealTarget,
    env: Record<string, string | undefined> = process.env
): LogprobHealProvider {
    if (target.Provider) {
        return target.Provider;
    }
    if (target.Endpoint && IsValidHttpEndpoint(target.Endpoint)) {
        const parsed = new URL(target.Endpoint.trim());
        const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase();
        const looksLikeOllama = (parsed.port === OLLAMA_DEFAULT_PORT || parsed.hostname.toLowerCase().includes('ollama'))
            && !pathname.endsWith('/v1');
        return looksLikeOllama ? 'ollama' : 'llamacpp';
    }
    if (target.Model?.trim()) {
        return 'mj-model';
    }
    if (env.LLAMACPP_BASE_URL?.trim() || env.LLAMACPP_PORT?.trim()) {
        return 'llamacpp';
    }
    if (env.OLLAMA_HOST?.trim()) {
        return 'ollama';
    }
    return 'llamacpp';
}

/** Find a matching MJ AI Model by `Name` or `APIName` (case-insensitive, active models preferred). */
function findMJModelByName(
    models: readonly MJAIModelEntityExtended[],
    modelName: string
): MJAIModelEntityExtended | undefined {
    const needle = modelName.trim().toLowerCase();
    if (!needle) {
        return undefined;
    }
    const matches = models.filter(m =>
        m.Name?.trim().toLowerCase() === needle ||
        m.APIName?.trim().toLowerCase() === needle
    );
    if (matches.length === 0) {
        return undefined;
    }
    return matches.find(m => m.IsActive) ?? matches[0];
}

/** Default ClassFactory instantiation helper. */
function defaultCreateInstance(driverClass: string, ...args: unknown[]): BaseLLM | undefined {
    return MJGlobal.Instance.ClassFactory.CreateInstance<BaseLLM>(BaseLLM, driverClass, ...args) ?? undefined;
}

/** Resolve API key for a driver class: explicit override → run resolver → env key. */
function resolveApiKeyForDriver(
    driverClass: string,
    explicitKey: string | undefined,
    resolver: AIAPIKeyResolver | undefined
): string {
    if (explicitKey?.trim()) {
        return explicitKey.trim();
    }
    const fromResolver = resolver?.(driverClass);
    if (fromResolver) {
        return fromResolver;
    }
    return GetAIAPIKey(driverClass) || '';
}

/** Instantiate a local/OpenAI-compatible provider (`llamacpp`, `ollama`, `openai`). */
function resolveDirectProviderLLM(
    provider: Exclude<LogprobHealProvider, 'mj-model'>,
    target: LogprobHealTarget,
    deps: LogprobLLMResolverDeps
): LogprobLLMResolutionResult {
    const createInstance = deps.CreateInstance ?? defaultCreateInstance;
    const env = deps.Env ?? process.env;
    const rawEndpoint = target.Endpoint?.trim();

    if (rawEndpoint && !IsValidHttpEndpoint(rawEndpoint)) {
        return { Warning: `[LogprobHeal] Invalid endpoint URL "${rawEndpoint}" (must be http:// or https://)` };
    }

    if (provider === 'ollama') {
        const endpoint = rawEndpoint
            ? NormalizeLogprobEndpoint(rawEndpoint, 'ollama')
            : (env.OLLAMA_HOST?.trim() || DEFAULT_LOCAL_OLLAMA_ENDPOINT);
        const model = target.Model?.trim();
        if (!model) {
            return { Warning: '[LogprobHeal] Ollama provider requires MJ_COMPUTER_USE_LOGPROB_MODEL (e.g. "gemma4:e2b")' };
        }
        const instance = createInstance('OllamaLLM', target.ApiKey ?? '');
        if (!instance) {
            return { Warning: '[LogprobHeal] OllamaLLM driver is not registered in ClassFactory' };
        }
        instance.SetAdditionalSettings({ baseUrl: endpoint });
        return {
            Resolved: {
                LLM: instance,
                Model: model,
                Provider: 'ollama',
                Description: `OllamaLLM(${model} @ ${endpoint})`,
            },
        };
    }

    if (provider === 'openai') {
        const model = target.Model?.trim();
        if (!model) {
            return { Warning: '[LogprobHeal] OpenAI provider requires MJ_COMPUTER_USE_LOGPROB_MODEL' };
        }
        const apiKey = resolveApiKeyForDriver('OpenAILLM', target.ApiKey, deps.APIKeyResolver);
        const endpoint = rawEndpoint ? NormalizeLogprobEndpoint(rawEndpoint, 'openai') : undefined;
        const instance = endpoint
            ? createInstance('OpenAILLM', apiKey, endpoint)
            : createInstance('OpenAILLM', apiKey);
        if (!instance) {
            return { Warning: '[LogprobHeal] OpenAILLM driver is not registered in ClassFactory' };
        }
        return {
            Resolved: {
                LLM: instance,
                Model: model,
                Provider: 'openai',
                Description: endpoint ? `OpenAILLM(${model} @ ${endpoint})` : `OpenAILLM(${model})`,
            },
        };
    }

    // provider === 'llamacpp' (works with llama-server and any local OpenAI-compatible server)
    const endpoint = rawEndpoint
        ? NormalizeLogprobEndpoint(rawEndpoint, 'llamacpp')
        : (env.LLAMACPP_BASE_URL?.trim() || DEFAULT_LOCAL_LLAMACPP_ENDPOINT);
    const model = target.Model?.trim() || DEFAULT_LOCAL_LLAMACPP_MODEL;
    const apiKey = target.ApiKey?.trim() || env.LLAMACPP_API_KEY?.trim() || '';
    const instance = createInstance('LlamaCppLLM', apiKey, endpoint);
    if (!instance) {
        return { Warning: '[LogprobHeal] LlamaCppLLM driver is not registered in ClassFactory' };
    }
    return {
        Resolved: {
            LLM: instance,
            Model: model,
            Provider: 'llamacpp',
            Description: `LlamaCppLLM(${model} @ ${endpoint})`,
        },
    };
}

/** Resolve a configured MJ `AI Model` by Name or APIName from `AIEngine`. */
async function resolveMJModelLLM(
    target: LogprobHealTarget,
    deps: LogprobLLMResolverDeps
): Promise<LogprobLLMResolutionResult> {
    const modelName = target.Model?.trim();
    if (!modelName) {
        return { Warning: '[LogprobHeal] Provider "mj-model" requires a model name' };
    }

    const loadModels = deps.LoadModels ?? (async () => {
        await AIEngine.Instance.Config(false, deps.ContextUser);
        return AIEngine.Instance.Models;
    });

    let models: readonly MJAIModelEntityExtended[];
    try {
        models = await loadModels();
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { Warning: `[LogprobHeal] Failed to load MJ AI Models for "${modelName}": ${message}` };
    }

    const matched = findMJModelByName(models, modelName);
    if (!matched) {
        // If Provider was not explicitly pinned to 'mj-model', gracefully fall back to local llama-server / Ollama
        // when local env vars are configured so `MJ_COMPUTER_USE_LOGPROB_MODEL=gemma-4-E2B-it-Q4_K_M` works cleanly.
        if (!target.Provider) {
            const env = deps.Env ?? process.env;
            if (env.LLAMACPP_BASE_URL?.trim() || env.LLAMACPP_PORT?.trim()) {
                return resolveDirectProviderLLM('llamacpp', target, deps);
            }
            if (env.OLLAMA_HOST?.trim()) {
                return resolveDirectProviderLLM('ollama', target, deps);
            }
        }
        return {
            Warning: `[LogprobHeal] AI Model "${modelName}" not found in MJ metadata (set MJ_COMPUTER_USE_LOGPROB_ENDPOINT for local llama-server/Ollama)`,
        };
    }

    const driverClass = matched.DriverClass?.trim();
    if (!driverClass) {
        return { Warning: `[LogprobHeal] AI Model "${matched.Name}" has no DriverClass configured` };
    }

    const apiKey = resolveApiKeyForDriver(driverClass, target.ApiKey, deps.APIKeyResolver);
    const createInstance = deps.CreateInstance ?? defaultCreateInstance;
    const instance = createInstance(driverClass, apiKey);
    if (!instance) {
        return { Warning: `[LogprobHeal] Driver class "${driverClass}" for AI Model "${matched.Name}" is not registered in ClassFactory` };
    }

    const apiModelName = matched.APIName?.trim() || matched.Name;
    return {
        Resolved: {
            LLM: instance,
            Model: apiModelName,
            Provider: 'mj-model',
            Description: `${driverClass}(${apiModelName})`,
        },
    };
}

/**
 * Resolve a declarative {@link LogprobHealTarget} into a ready-to-call
 * `BaseLLM` + model identifier. Never throws — returns `{ Warning }` on failure
 * so callers can degrade gracefully without breaking test execution.
 */
export async function ResolveLogprobLLM(
    target: LogprobHealTarget,
    deps: LogprobLLMResolverDeps = {}
): Promise<LogprobLLMResolutionResult> {
    try {
        const provider = InferLogprobProvider(target, deps.Env);
        if (provider === 'mj-model') {
            return await resolveMJModelLLM(target, deps);
        }
        return resolveDirectProviderLLM(provider, target, deps);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { Warning: `[LogprobHeal] Unexpected error resolving logprob LLM: ${message}` };
    }
}
