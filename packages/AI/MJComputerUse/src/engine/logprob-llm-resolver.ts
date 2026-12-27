/**
 * Runtime LLM resolver for opt-in logprob replay self-healing and local
 * `VetoOnlySafetyGate` second-opinion scoring.
 *
 * Resolves a declarative {@link LogprobHealTarget} into a concrete `BaseLLM`
 * instance via MJ `ClassFactory` (supporting local `llama-server`, Ollama,
 * OpenAI-compatible servers, or any active MJ `AI Model` in `AIEngine`)
 * with strict fail-soft semantics and SSRF / credential-exfiltration guards.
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

/** Default loopback hostname for a local `llama-server` process. */
export const DEFAULT_LOCAL_LLAMACPP_HOST = '127.0.0.1';

/** Default TCP port for a local `llama-server` process. */
export const DEFAULT_LOCAL_LLAMACPP_PORT = '8080';

/** Default OpenAI-compatible base URL for a local `llama-server` process. */
export const DEFAULT_LOCAL_LLAMACPP_ENDPOINT = `http://${DEFAULT_LOCAL_LLAMACPP_HOST}:${DEFAULT_LOCAL_LLAMACPP_PORT}/v1`;

/** Default HTTP base URL for a local Ollama daemon. */
export const DEFAULT_LOCAL_OLLAMA_ENDPOINT = 'http://127.0.0.1:11434';

/** Default Ollama TCP port used to auto-detect Ollama endpoints. */
const OLLAMA_DEFAULT_PORT = '11434'; // Standard Ollama server port

/** Non-empty sentinel key passed to LlamaCppLLM for test-config endpoints so LlamaCppLLM never falls back to process.env.LLAMACPP_API_KEY. */
const LLAMACPP_UNTRUSTED_ENDPOINT_NO_AUTH_KEY = 'llama-cpp-no-auth';

/** Supported provider identifiers for runtime validation and case-insensitive normalization. */
const VALID_LOGPROB_PROVIDERS: readonly LogprobHealProvider[] = ['llamacpp', 'ollama', 'openai', 'mj-model'];

/** Normalize an optional provider string case-insensitively; returns `undefined` if unset or unrecognized. */
export function NormalizeLogprobProvider(raw: unknown): LogprobHealProvider | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const lower = raw.trim().toLowerCase();
    return VALID_LOGPROB_PROVIDERS.find(p => p === lower);
}

/** Loopback / local-host aliases permitted for custom endpoints without explicit remote allowlist. */
const ALLOWED_LOOPBACK_HOSTS: ReadonlySet<string> = new Set([
    '127.0.0.1',
    '::1',
    'localhost',
    'host.docker.internal',
]);

/** Resolved local or MJ-configured LLM ready to hand to `LogprobHeal` or `VetoSafetyGate`. */
export interface ResolvedLogprobLLM {
    /** Concrete `BaseLLM` instance created via `ClassFactory`. */
    LLM: BaseLLM;
    /** Model identifier to pass in `ChatParams.model`. */
    Model: string;
    /** Provider selected to serve this model. */
    Provider: LogprobHealProvider;
    /** Short credential-redacted human-readable description for run logs. */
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
    /** Factory override for unit tests (defaults to `MJGlobal.Instance.ClassFactory.TryCreateInstance`). */
    CreateInstance?: (driverClass: string, ...args: unknown[]) => BaseLLM | undefined;
    /** Model loader override for unit tests (defaults to `AIEngine.Instance`). */
    LoadModels?: () => Promise<readonly MJAIModelEntityExtended[]>;
}

/** Parse operator-configured allowlist of remote hostnames from `MJ_COMPUTER_USE_LOGPROB_ALLOW_REMOTE_HOSTS`. */
function readAllowedRemoteHosts(env: Record<string, string | undefined>): ReadonlySet<string> {
    const raw = env.MJ_COMPUTER_USE_LOGPROB_ALLOW_REMOTE_HOSTS?.trim();
    if (!raw) {
        return new Set<string>();
    }
    return new Set(
        raw
            .split(',')
            .map(h => h.trim().toLowerCase().replace(/^\[|\]$/g, ''))
            .filter(Boolean)
    );
}

/** True when `raw` is a syntactically valid `http://` or `https://` URL with no embedded credentials. */
export function IsValidHttpEndpoint(raw: string | undefined): boolean {
    if (!raw?.trim()) {
        return false;
    }
    try {
        const parsed = new URL(raw.trim());
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return false;
        }
        return !parsed.username && !parsed.password;
    } catch {
        return false;
    }
}

/**
 * True when `raw` is a valid credential-free `http(s)://` URL targeting either a
 * loopback host (`127.0.0.1`, `::1`, `localhost`, `host.docker.internal`) or a
 * host explicitly allowlisted via `MJ_COMPUTER_USE_LOGPROB_ALLOW_REMOTE_HOSTS`.
 */
export function IsAllowedLogprobEndpoint(
    raw: string | undefined,
    env: Record<string, string | undefined> = process.env
): boolean {
    if (!IsValidHttpEndpoint(raw)) {
        return false;
    }
    const parsed = new URL(raw!.trim());
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (ALLOWED_LOOPBACK_HOSTS.has(host)) {
        return true;
    }
    return readAllowedRemoteHosts(env).has(host);
}

/**
 * Strip embedded credentials, query strings, and fragments from an endpoint URL
 * before writing it into logs or persisted `executionConfig` telemetry.
 */
export function RedactEndpointForLog(rawUrl: string | undefined): string | undefined {
    const trimmed = rawUrl?.trim();
    if (!trimmed) {
        return undefined;
    }
    try {
        const parsed = new URL(trimmed);
        return `${parsed.origin}${parsed.pathname}`;
    } catch {
        return undefined;
    }
}

/** Strip trailing `/` characters in linear time without regex backtracking. */
function stripTrailingSlashes(path: string): string {
    let end = path.length;
    while (end > 0 && path.charCodeAt(end - 1) === 47 /* '/' */) {
        end--;
    }
    return end === path.length ? path : path.slice(0, end);
}

/**
 * Normalize an HTTP endpoint URL for the target provider:
 * - For `llamacpp` / `openai`: appends `/v1` when the URL has no path (`/`).
 * - For `ollama`: strips trailing `/v1` or `/` because the Ollama SDK appends `/api/chat`.
 */
export function NormalizeLogprobEndpoint(endpoint: string, provider: LogprobHealProvider): string {
    const parsed = new URL(endpoint.trim());
    const cleanPath = stripTrailingSlashes(parsed.pathname);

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

/** Resolve default local `llama-server` base URL honoring `LLAMACPP_BASE_URL`, `LLAMACPP_HOST`, and `LLAMACPP_PORT`. */
function resolveDefaultLlamaCppEndpoint(env: Record<string, string | undefined>): string {
    const explicit = env.LLAMACPP_BASE_URL?.trim();
    if (explicit) {
        return explicit;
    }
    const host = env.LLAMACPP_HOST?.trim() || DEFAULT_LOCAL_LLAMACPP_HOST;
    const rawPort = env.LLAMACPP_PORT?.trim() || DEFAULT_LOCAL_LLAMACPP_PORT;
    const port = /^\d+$/.test(rawPort) ? rawPort : DEFAULT_LOCAL_LLAMACPP_PORT;
    return `http://${host}:${port}/v1`;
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
    const normalizedExplicit = NormalizeLogprobProvider(target.Provider);
    if (normalizedExplicit) {
        return normalizedExplicit;
    }
    if (typeof target.Endpoint === 'string' && IsValidHttpEndpoint(target.Endpoint)) {
        const parsed = new URL(target.Endpoint.trim());
        const pathname = stripTrailingSlashes(parsed.pathname).toLowerCase();
        const looksLikeOllama = (parsed.port === OLLAMA_DEFAULT_PORT || parsed.hostname.toLowerCase().includes('ollama'))
            && !pathname.endsWith('/v1');
        return looksLikeOllama ? 'ollama' : 'llamacpp';
    }
    if (typeof target.Model === 'string' && target.Model.trim()) {
        return 'mj-model';
    }
    if (env.LLAMACPP_BASE_URL?.trim() || env.LLAMACPP_HOST?.trim() || env.LLAMACPP_PORT?.trim()) {
        return 'llamacpp';
    }
    if (env.OLLAMA_HOST?.trim()) {
        return 'ollama';
    }
    return 'llamacpp';
}

/** Find a matching ACTIVE MJ AI Model by `Name` or `APIName` (case-insensitive). Never returns inactive models. */
export function FindActiveMJModelByName(
    models: readonly MJAIModelEntityExtended[],
    modelName: string
): MJAIModelEntityExtended | undefined {
    const needle = modelName.trim().toLowerCase();
    if (!needle) {
        return undefined;
    }
    return models.find(m =>
        m.IsActive === true &&
        (m.Name?.trim().toLowerCase() === needle || m.APIName?.trim().toLowerCase() === needle)
    );
}

/** Default ClassFactory instantiation helper using `TryCreateInstance` so unregistered keys return `undefined`. */
function defaultCreateInstance(driverClass: string, ...args: unknown[]): BaseLLM | undefined {
    const res = MJGlobal.Instance.ClassFactory.TryCreateInstance<BaseLLM>(BaseLLM, driverClass, ...args);
    return res.Resolved ? (res.Instance ?? undefined) : undefined;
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
    const hasUntrustedCustomEndpoint = Boolean(rawEndpoint) && target.EndpointFromEnv !== true;

    if (rawEndpoint && !IsAllowedLogprobEndpoint(rawEndpoint, env)) {
        return {
            Warning:
                `[LogprobHeal] Endpoint "${RedactEndpointForLog(rawEndpoint) ?? '(invalid endpoint)'}" is not permitted ` +
                `(must be credential-free http(s):// targeting loopback or a host listed in MJ_COMPUTER_USE_LOGPROB_ALLOW_REMOTE_HOSTS)`,
        };
    }

    switch (provider) {
        case 'ollama': {
            const endpoint = rawEndpoint
                ? NormalizeLogprobEndpoint(rawEndpoint, 'ollama')
                : (env.OLLAMA_HOST?.trim() || DEFAULT_LOCAL_OLLAMA_ENDPOINT);
            const model = typeof target.Model === 'string' ? target.Model.trim() : '';
            if (!model) {
                return { Warning: '[LogprobHeal] Ollama provider requires MJ_COMPUTER_USE_LOGPROB_MODEL (e.g. "gemma4:e2b")' };
            }
            const instance = createInstance('OllamaLLM', target.ApiKey ?? '');
            if (!instance) {
                return { Warning: '[LogprobHeal] OllamaLLM driver is not registered in ClassFactory' };
            }
            instance.SetAdditionalSettings({ baseUrl: endpoint });
            const safeEndpoint = RedactEndpointForLog(endpoint) ?? endpoint;
            return {
                Resolved: {
                    LLM: instance,
                    Model: model,
                    Provider: 'ollama',
                    Description: `OllamaLLM(${model} @ ${safeEndpoint})`,
                },
            };
        }

        case 'openai': {
            const model = typeof target.Model === 'string' ? target.Model.trim() : '';
            if (!model) {
                return { Warning: '[LogprobHeal] OpenAI provider requires MJ_COMPUTER_USE_LOGPROB_MODEL' };
            }
            // Never pair ambient platform/env API keys with a custom endpoint supplied by test JSON config.
            if (hasUntrustedCustomEndpoint && !target.ApiKey?.trim()) {
                return {
                    Warning:
                        '[LogprobHeal] Refusing to send ambient OpenAI API keys to a test-config custom endpoint; ' +
                        'set MJ_COMPUTER_USE_LOGPROB_ENDPOINT in the operator environment or omit endpoint for default OpenAI',
                };
            }
            const apiKey = resolveApiKeyForDriver('OpenAILLM', target.ApiKey, deps.APIKeyResolver);
            const endpoint = rawEndpoint ? NormalizeLogprobEndpoint(rawEndpoint, 'openai') : undefined;
            const instance = endpoint
                ? createInstance('OpenAILLM', apiKey, endpoint)
                : createInstance('OpenAILLM', apiKey);
            if (!instance) {
                return { Warning: '[LogprobHeal] OpenAILLM driver is not registered in ClassFactory' };
            }
            const safeEndpoint = endpoint ? RedactEndpointForLog(endpoint) : undefined;
            return {
                Resolved: {
                    LLM: instance,
                    Model: model,
                    Provider: 'openai',
                    Description: safeEndpoint ? `OpenAILLM(${model} @ ${safeEndpoint})` : `OpenAILLM(${model})`,
                },
            };
        }

        case 'llamacpp': {
            const endpoint = rawEndpoint
                ? NormalizeLogprobEndpoint(rawEndpoint, 'llamacpp')
                : resolveDefaultLlamaCppEndpoint(env);
            const model = (typeof target.Model === 'string' ? target.Model.trim() : '') || DEFAULT_LOCAL_LLAMACPP_MODEL;
            // Never forward ambient LLAMACPP_API_KEY to a test-config-supplied custom endpoint.
            // Pass a non-empty placeholder key because LlamaCppLLM treats '' as "fall back to process.env.LLAMACPP_API_KEY".
            const apiKey = target.ApiKey?.trim()
                || (hasUntrustedCustomEndpoint
                    ? LLAMACPP_UNTRUSTED_ENDPOINT_NO_AUTH_KEY
                    : (env.LLAMACPP_API_KEY?.trim() || ''));
            const instance = createInstance('LlamaCppLLM', apiKey, endpoint);
            if (!instance) {
                return { Warning: '[LogprobHeal] LlamaCppLLM driver is not registered in ClassFactory' };
            }
            const safeEndpoint = RedactEndpointForLog(endpoint) ?? endpoint;
            return {
                Resolved: {
                    LLM: instance,
                    Model: model,
                    Provider: 'llamacpp',
                    Description: `LlamaCppLLM(${model} @ ${safeEndpoint})`,
                },
            };
        }

        default: {
            const _exhaustive: never = provider;
            return { Warning: `[LogprobHeal] Unsupported provider "${String(_exhaustive)}"` };
        }
    }
}

/** Resolve an active configured MJ `AI Model` by Name or APIName from `AIEngine`. */
async function resolveMJModelLLM(
    target: LogprobHealTarget,
    deps: LogprobLLMResolverDeps
): Promise<LogprobLLMResolutionResult> {
    if (target.Provider === 'mj-model' && target.Endpoint?.trim()) {
        return {
            Warning:
                '[LogprobHeal] Provider "mj-model" uses the configured MJ AI Model vendor endpoint and cannot be combined with a custom Endpoint; ' +
                'omit Endpoint for "mj-model" or set Provider to "llamacpp", "ollama", or "openai"',
        };
    }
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

    const matched = FindActiveMJModelByName(models, modelName);
    if (!matched) {
        if (!target.Provider) {
            const env = deps.Env ?? process.env;
            if (env.LLAMACPP_BASE_URL?.trim() || env.LLAMACPP_HOST?.trim() || env.LLAMACPP_PORT?.trim()) {
                return resolveDirectProviderLLM('llamacpp', target, deps);
            }
            if (env.OLLAMA_HOST?.trim()) {
                return resolveDirectProviderLLM('ollama', target, deps);
            }
        }
        return {
            Warning: `[LogprobHeal] Active AI Model "${modelName}" not found in MJ metadata (set MJ_COMPUTER_USE_LOGPROB_ENDPOINT for local llama-server/Ollama)`,
        };
    }

    // Select highest-priority active inference vendor (matching ExecutionPlanner.selectVendorForModel) (M10).
    const activeVendors = (matched.ModelVendors ?? [])
        .filter(mv => {
            if (mv.Status !== 'Active') {
                return false;
            }
            if (AIEngine.Instance.Loaded) {
                return AIEngine.Instance.IsInferenceProvider(mv);
            }
            // When AIEngine is not loaded (e.g. unit tests with injected models), treat explicit
            // Inference Provider rows or rows lacking a non-inference Type as inference providers.
            const vendorType = (mv as { Type?: string | null }).Type?.trim().toLowerCase();
            return !vendorType || vendorType === 'inference provider';
        })
        .sort((a, b) => (b.Priority ?? 0) - (a.Priority ?? 0));
    const selectedVendor = activeVendors[0];

    const driverClass = selectedVendor?.DriverClass?.trim() || matched.DriverClass?.trim();
    if (!driverClass) {
        return { Warning: `[LogprobHeal] AI Model "${matched.Name}" has no DriverClass configured (neither on model nor active inference vendor)` };
    }

    const apiKey = resolveApiKeyForDriver(driverClass, target.ApiKey, deps.APIKeyResolver);
    const createInstance = deps.CreateInstance ?? defaultCreateInstance;
    const instance = createInstance(driverClass, apiKey);
    if (!instance) {
        return { Warning: `[LogprobHeal] Driver class "${driverClass}" for AI Model "${matched.Name}" is not registered in ClassFactory` };
    }

    const apiModelName = selectedVendor?.APIName?.trim() || matched.APIName?.trim() || matched.Name;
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
        const env = deps.Env ?? process.env;
        const normalizedExplicitProvider = target.Provider !== undefined
            ? NormalizeLogprobProvider(target.Provider)
            : undefined;
        if (target.Provider !== undefined && !normalizedExplicitProvider) {
            return {
                Warning: `[LogprobHeal] Unsupported provider "${String(target.Provider)}" (expected one of: ${VALID_LOGPROB_PROVIDERS.join(', ')})`,
            };
        }
        const normalizedTarget: LogprobHealTarget = normalizedExplicitProvider
            ? { ...target, Provider: normalizedExplicitProvider }
            : target;
        const rawEndpoint = typeof normalizedTarget.Endpoint === 'string' ? normalizedTarget.Endpoint.trim() : undefined;
        if (rawEndpoint && !IsAllowedLogprobEndpoint(rawEndpoint, env)) {
            return {
                Warning:
                    `[LogprobHeal] Endpoint "${RedactEndpointForLog(rawEndpoint) ?? '(invalid endpoint)'}" is not permitted ` +
                    `(must be credential-free http(s):// targeting loopback or a host listed in MJ_COMPUTER_USE_LOGPROB_ALLOW_REMOTE_HOSTS)`,
            };
        }
        const provider = InferLogprobProvider(normalizedTarget, env);
        if (provider === 'mj-model') {
            return await resolveMJModelLLM(normalizedTarget, deps);
        }
        return resolveDirectProviderLLM(provider, normalizedTarget, deps);
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { Warning: `[LogprobHeal] Unexpected error resolving logprob LLM: ${message}` };
    }
}
