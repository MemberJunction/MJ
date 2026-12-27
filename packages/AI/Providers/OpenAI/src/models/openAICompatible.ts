import { BaseLLM, ChatParams, ChatResult, OpenAICompatibleProviderSettings } from '@memberjunction/ai';
import { RegisterClass } from '@memberjunction/global';
import { OpenAILLM } from './openAI';

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

interface ParsedOpenAICompatibleCredential {
    APIKey: string;
    Endpoint?: string;
}

interface CombinedStreamDelta {
    content?: string | null;
    reasoning?: string | null;
    reasoning_content?: string | null;
}

interface CombinedStreamChunk {
    choices?: Array<{
        delta?: CombinedStreamDelta;
        finish_reason?: string | null;
    }>;
    usage?: unknown;
}

/**
 * Validates that a base URL for {@link OpenAICompatibleLLM} uses `https://`, or `http://`
 * strictly for loopback hosts (`localhost`, `127.0.0.1`, `[::1]`) when `allowInsecureLocalHTTP`
 * is explicitly enabled. Rejects all other schemes and non-loopback `http://` endpoints.
 */
export function ValidateOpenAICompatibleBaseURL(baseURL: string, allowInsecureLocalHTTP: boolean = false): string {
    const trimmed = baseURL?.trim();
    if (!trimmed) {
        throw new Error('OpenAICompatibleLLM requires a non-empty BaseURL.');
    }

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error(`OpenAICompatibleLLM received an invalid BaseURL: '${trimmed}'.`);
    }

    if (parsed.protocol === 'https:') {
        return trimmed;
    }

    if (parsed.protocol === 'http:') {
        const hostname = parsed.hostname.toLowerCase();
        if (allowInsecureLocalHTTP && LOOPBACK_HOSTS.has(hostname)) {
            return trimmed;
        }
        throw new Error(
            `OpenAICompatibleLLM rejected insecure HTTP BaseURL '${trimmed}'. ` +
            `Use https://, or set AllowInsecureLocalHTTP: true for loopback hosts (localhost, 127.0.0.1, [::1]) only.`
        );
    }

    throw new Error(
        `OpenAICompatibleLLM rejected unsupported BaseURL protocol '${parsed.protocol}'. Only https:// (or loopback http:// with AllowInsecureLocalHTTP: true) is permitted.`
    );
}

/**
 * Parses a raw API key or serialized `MJ: Credentials` JSON payload (`{"apiKey":"..."}` or
 * `{"apiKey":"...","endpoint":"https://..."}`) for {@link OpenAICompatibleLLM}.
 * Fails closed on empty keys or malformed JSON without quoting the raw secret text.
 */
export function ParseOpenAICompatibleCredential(rawApiKey: string, envSuffix?: string | null): ParsedOpenAICompatibleCredential {
    const trimmed = typeof rawApiKey === 'string' ? rawApiKey.trim() : '';
    if (!trimmed) {
        const suffixHint = envSuffix?.trim()
            ? ` Set AI_VENDOR_API_KEY__${envSuffix.trim().toUpperCase()} or bind an MJ Credential to the vendor.`
            : ' Bind an MJ Credential to the vendor or configure APIKeyEnvSuffix.';
        throw new Error(`OpenAICompatibleLLM requires a non-empty API key (never falls back to OpenAI's key).${suffixHint}`);
    }

    if (!trimmed.startsWith('{')) {
        return { APIKey: trimmed };
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(trimmed);
    } catch {
        throw new Error(
            'OpenAICompatibleLLM received a credential starting with "{" that is not valid JSON. ' +
            'Check the bound MJ Credential or AI_VENDOR_API_KEY__* environment variable.'
        );
    }

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('OpenAICompatibleLLM received a JSON credential that is not an object.');
    }

    const record = parsed as Record<string, unknown>;
    const rawKey = typeof record['apiKey'] === 'string'
        ? record['apiKey']
        : typeof record['token'] === 'string'
            ? record['token']
            : '';
    const extractedKey = rawKey.trim();
    if (!extractedKey) {
        throw new Error(
            'OpenAICompatibleLLM received a JSON credential without a non-empty "apiKey" field.'
        );
    }

    const rawEndpoint = typeof record['endpoint'] === 'string'
        ? record['endpoint']
        : typeof record['baseURL'] === 'string'
            ? record['baseURL']
            : undefined;
    const endpoint = rawEndpoint?.trim() || undefined;

    return { APIKey: extractedKey, Endpoint: endpoint };
}

/**
 * General-purpose, metadata-driven OpenAI-compatible LLM driver.
 *
 * Allows any OpenAI-compatible inference vendor (e.g. Subquadratic / SubQ, Together, local
 * vLLM/oMLX) to be onboarded purely via `AIVendor.Configuration.ModelDefaults.LLM.OpenAICompatible`
 * and/or `AIModelVendor.ModelConfiguration.LLM.OpenAICompatible` with zero new provider packages.
 *
 * Security invariants:
 * - Never falls back to `AI_VENDOR_API_KEY__OPENAILLM` or `OPENAI_API_KEY`.
 * - Enforces `https://` for `BaseURL` (loopback `http://` allowed only with `AllowInsecureLocalHTTP: true`).
 * - Refuses to execute requests when no `BaseURL` is configured (so third-party keys never hit `api.openai.com`).
 * - Accepts both plain API keys and serialized `MJ: Credentials` JSON payloads (`{"apiKey":"...","endpoint":"..."}`).
 */
@RegisterClass(BaseLLM, 'OpenAICompatibleLLM')
export class OpenAICompatibleLLM extends OpenAILLM {
    private readonly _providerConfig: OpenAICompatibleProviderSettings;
    private readonly _configuredBaseURL: string | undefined;

    constructor(apiKey: string, config?: OpenAICompatibleProviderSettings | null) {
        const normalizedConfig: OpenAICompatibleProviderSettings = config ?? {};
        const parsedCredential = ParseOpenAICompatibleCredential(apiKey, normalizedConfig.APIKeyEnvSuffix);
        const rawBaseURL = parsedCredential.Endpoint ?? normalizedConfig.BaseURL ?? undefined;
        const validatedBaseURL = rawBaseURL
            ? ValidateOpenAICompatibleBaseURL(rawBaseURL, normalizedConfig.AllowInsecureLocalHTTP === true)
            : undefined;

        const additionalOptions = OpenAICompatibleLLM.buildAdditionalClientOptions(normalizedConfig);
        super(parsedCredential.APIKey, validatedBaseURL, additionalOptions);

        this._providerConfig = normalizedConfig;
        this._configuredBaseURL = validatedBaseURL;
    }

    /** Returns the resolved provider configuration for this driver instance. */
    public get ProviderConfig(): Readonly<OpenAICompatibleProviderSettings> {
        return this._providerConfig;
    }

    /** Returns the validated base URL configured for this driver instance, if any. */
    public get ConfiguredBaseURL(): string | undefined {
        return this._configuredBaseURL;
    }

    protected override get SupportsResponseFormatWithTools(): boolean {
        return this._providerConfig.SupportsResponseFormatWithTools !== false;
    }

    protected override get IncludeStreamingUsage(): boolean {
        return this._providerConfig.IncludeStreamingUsage !== false;
    }

    protected override async nonStreamingChatCompletion(params: ChatParams): Promise<ChatResult> {
        this.ensureConfiguredBaseURL();
        return super.nonStreamingChatCompletion(params);
    }

    protected override async createStreamingRequest(params: ChatParams): Promise<unknown> {
        this.ensureConfiguredBaseURL();
        return super.createStreamingRequest(params);
    }

    /**
     * Applies metadata-configured request adaptations (`FixedTemperature`, `MirrorMaxTokens`)
     * on both streaming and non-streaming requests.
     */
    protected override getProviderRequestExtras(params: ChatParams): Record<string, unknown> {
        const extras: Record<string, unknown> = {};

        if (
            this._providerConfig.FixedTemperature != null &&
            params.temperature != null &&
            params.temperature !== this._providerConfig.FixedTemperature
        ) {
            extras.temperature = this._providerConfig.FixedTemperature;
        }

        if (this._providerConfig.MirrorMaxTokens === true && params.maxOutputTokens != null) {
            extras.max_tokens = params.maxOutputTokens;
        }

        return extras;
    }

    /**
     * Handles streaming SSE chunks that carry BOTH `delta.reasoning` (or `delta.reasoning_content`)
     * and `delta.content` in the same event (e.g. SubQ attaches an opaque reasoning token to the
     * first content chunk). Preserves both instead of letting {@link OpenAILLM.processStreamingChunk}
     * return early on `delta.reasoning` and drop `delta.content`.
     */
    protected override processStreamingChunk(chunk: CombinedStreamChunk): {
        content: string;
        finishReason?: string;
        usage?: unknown;
    } {
        const firstChoice = chunk?.choices?.[0];
        const delta = firstChoice?.delta;
        const reasoningText = delta?.reasoning_content || delta?.reasoning;

        if (delta && reasoningText && delta.content) {
            if (!this._thinkingExtractor) {
                this.initializeThinkingStreamState();
            }
            this._thinkingExtractor?.AppendThinking(reasoningText);

            const contentOnlyChunk: CombinedStreamChunk = {
                ...chunk,
                choices: [
                    {
                        ...firstChoice,
                        delta: {
                            ...delta,
                            reasoning: undefined,
                            reasoning_content: undefined,
                        },
                    },
                    ...(chunk.choices?.slice(1) ?? []),
                ],
            };
            return super.processStreamingChunk(contentOnlyChunk);
        }

        return super.processStreamingChunk(chunk);
    }

    private ensureConfiguredBaseURL(): void {
        if (!this._configuredBaseURL) {
            throw new Error(
                'OpenAICompatibleLLM cannot execute requests without a configured BaseURL. ' +
                'Set LLM.OpenAICompatible.BaseURL in AIVendor.Configuration.ModelDefaults or AIModelVendor.ModelConfiguration.'
            );
        }
    }

    private static buildAdditionalClientOptions(
        config: OpenAICompatibleProviderSettings
    ): Record<string, unknown> | undefined {
        if (!config.Headers) {
            return undefined;
        }
        const entries = Object.entries(config.Headers).filter(
            ([k, v]) => typeof k === 'string' && k.trim().length > 0 && typeof v === 'string'
        );
        if (entries.length === 0) {
            return undefined;
        }
        return { defaultHeaders: Object.fromEntries(entries) };
    }
}
