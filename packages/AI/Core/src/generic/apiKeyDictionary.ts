import { MJGlobal } from '@memberjunction/global';

/**
 * Represents an API key configuration for AI services.
 * Used to provide API keys at runtime for specific AI driver classes.
 */
export interface AIAPIKey {
    /**
     * The driver class name (e.g., 'OpenAILLM', 'AnthropicLLM', 'GroqLLM')
     * This should match the exact driver class name used by the AI provider
     */
    driverClass: string;
    
    /**
     * The API key value for the specified driver class
     */
    apiKey: string;

    /**
     * Optional `MJ: Credentials.ID` associated with this runtime key.
     * When supplied, AI privacy evaluation resolves the linked `AIVendorAgreement`
     * for this credential instead of falling back to the vendor's `Standard` agreement.
     */
    credentialId?: string;
}

/**
 * Driver-to-driver environment-variable fallbacks for vendors whose sibling drivers share the same
 * API key. Checked only when the requested driver's own `AI_VENDOR_API_KEY__<DRIVER>` variable is
 * unset so explicit per-driver keys always win.
 */
const DRIVER_API_KEY_FALLBACKS: Readonly<Record<string, readonly string[]>> = {
    OPENAIAUDIOGENERATOR: ['OPENAILLM'],
};

/**
 * Default AI API Key Dictionary. You can override this with a custom implementation by creating a sub-class of this class and doing whatever you want in that class
 * Make sure any sub-class implementation is registered with the RegisterClass decorator and a priority higher than 1.
 */
export class AIAPIKeys { 
    private static readonly _apiKeyPrefix = 'AI_VENDOR_API_KEY__';

    // cache the result to not go back to the env package as much
    protected static _cachedAPIKeys: { [key: string]: string } = {};
    protected GetCachedAPIKey(AIDriverName: string): string {
        const normalizedKey = AIDriverName.toUpperCase();
        return AIAPIKeys._cachedAPIKeys[normalizedKey];
    }

    protected SetCachedAPIKey(AIDriverName: string, value: string) {
        const normalizedKey = AIDriverName.toUpperCase();
        AIAPIKeys._cachedAPIKeys[normalizedKey] = value;
    }
    
    public GetAPIKey(AIDriverName: string): string {
        // A row with no driver class has no key — that is an ANSWER, not a crash (#3532). This threw
        // `Cannot read properties of null (reading 'toUpperCase')` for one malformed AI model row and
        // took out prompt execution entirely, naming neither the row nor the operation. Every caller
        // already handles a falsy key; none of them expected this to throw.
        if (!AIDriverName) {
            return undefined;
        }
        const normalizedKey = AIDriverName.toUpperCase();
        const direct = this.lookupDirectEnvKey(normalizedKey);
        if (direct) {
            return direct;
        }
        const fallbacks = DRIVER_API_KEY_FALLBACKS[normalizedKey];
        if (fallbacks) {
            for (const fallbackDriver of fallbacks) {
                const fallbackVal = this.lookupDirectEnvKey(fallbackDriver);
                if (fallbackVal) {
                    return fallbackVal;
                }
            }
        }
        return undefined;
    }

    private lookupDirectEnvKey(normalizedDriverName: string): string | undefined {
        const cached = this.GetCachedAPIKey(normalizedDriverName);
        if (cached) {
            return cached;
        }
        const envKey = AIAPIKeys._apiKeyPrefix + normalizedDriverName;
        const value = this.getEnvVariableCaseInsensitive(envKey);
        if (value) {
            this.SetCachedAPIKey(normalizedDriverName, value);
            return value;
        }
        return undefined;
    }

    protected getEnvVariableCaseInsensitive(name: string): string | undefined {
        const upperName = name.toUpperCase();
        const envKey = Object.keys(process.env).find(key => key.toUpperCase() === upperName);
        return envKey ? process.env[envKey] : undefined;
    }
}

/**
 * Which credentials a run may spend.
 *
 * - `'Any'` (the default): the run's own credentials first, then the platform's — MJ Credentials
 *   bound to the prompt, model or vendor, then the `AI_VENDOR_API_KEY__<DRIVER>` environment keys.
 * - `'RuntimeOnly'`: only what the caller supplied for this run — `apiKeys`, or a per-request
 *   `credentialId` on a prompt. A driver class the run carries no key for has NO key, so that vendor
 *   is not a candidate and failover cannot reach the platform account.
 *
 * A host that runs work for a customer on the customer's own key sets `'RuntimeOnly'`, so a key the
 * customer did not supply is a visible failure rather than a silent charge to the platform.
 */
export type AICredentialScope = 'Any' | 'RuntimeOnly';

/**
 * Where a credential comes from, from the point of view of the run spending it.
 *
 * - `'Runtime'`: supplied by the caller for this run — `apiKeys`, or a prompt's per-request `credentialId`.
 * - `'PlatformCredential'`: MJ Credentials the platform configured — `AICredentialBinding`s on the
 *   prompt-model, model-vendor or vendor, and a vendor's default credential.
 * - `'Environment'`: the platform's `AI_VENDOR_API_KEY__<DRIVER>` keys, and any host seam whose
 *   default is them (a registered `AIAPIKeys` subclass, `RealtimeClientSessionService.getAPIKeyForDriver`).
 */
export type AICredentialSource = 'Runtime' | 'PlatformCredential' | 'Environment';

/**
 * Whether a run under `scope` may spend a credential from `source`. Every credential-scope decision
 * goes through here, so adding an {@link AICredentialScope} value is a compile error in this switch
 * until it is answered — never a value that silently behaves as `'Any'` at a call site that compared
 * against `'RuntimeOnly'`. A value outside the type (an untyped caller) throws, failing closed.
 *
 * @param scope The run's scope; omitted means `'Any'`.
 * @param source The source a caller is about to consult.
 */
export function CredentialScopeAllows(scope: AICredentialScope | undefined, source: AICredentialSource): boolean {
    const effective = scope ?? 'Any';
    switch (effective) {
        case 'Any':
            return true;
        case 'RuntimeOnly':
            return source === 'Runtime';
        default: {
            const unhandled: never = effective;
            throw new Error(`Unknown AI credential scope '${String(unhandled)}'; expected 'Any' or 'RuntimeOnly'`);
        }
    }
}

/**
 * Helper function that gets the API Key for a given AI Driver Name using the AIAPIKeys class or any registered sub-class of AIAPIKeys
 * @param AIDriverName 
 * @param apiKeys - optional array of AIAPIKey objects to check first before falling back to the global AIAPIKeys class
 * @param verbose - optional flag to enable verbose logging
 * @param scope - `'RuntimeOnly'` answers from `apiKeys` alone and never falls back to the global key; see {@link AICredentialScope}
 * @returns The key, or `undefined` when none applies
 */
export function GetAIAPIKey(AIDriverName: string, apiKeys?: AIAPIKey[], verbose?: boolean, scope: AICredentialScope = 'Any'): string {
    const normalizedDriver = AIDriverName ? AIDriverName.toUpperCase() : '';
    const localKey = normalizedDriver
        ? apiKeys?.find(k => k.driverClass?.toUpperCase() === normalizedDriver)
        : undefined;
    if (localKey) {
        if (verbose) {
            console.log(`   Using local API key for driver class: ${AIDriverName}`);
        }
        return localKey.apiKey;
    }
    const fallbacks = normalizedDriver ? DRIVER_API_KEY_FALLBACKS[normalizedDriver] : undefined;
    if (fallbacks && apiKeys && apiKeys.length > 0) {
        for (const fallbackDriver of fallbacks) {
            const fallbackLocalKey = apiKeys.find(k => k.driverClass?.toUpperCase() === fallbackDriver);
            if (fallbackLocalKey) {
                if (verbose) {
                    console.log(`   Using fallback local API key (${fallbackLocalKey.driverClass}) for driver class: ${AIDriverName}`);
                }
                return fallbackLocalKey.apiKey;
            }
        }
    }
    if (!CredentialScopeAllows(scope, 'Environment')) {
        if (verbose) {
            console.log(`   No local API key found for driver class ${AIDriverName}; credential scope ${scope} does not allow the global key`);
        }
        return undefined;
    }
    if (verbose && apiKeys && apiKeys.length > 0) {
        console.log(`   No local API key found for driver class ${AIDriverName}, using global key`);
    }
    return GetAIAPIKeyGlobal(AIDriverName);
}

export function GetAIAPIKeyGlobal(AIDriverName: string): string {
    const obj = MJGlobal.Instance.ClassFactory.CreateInstance<AIAPIKeys>(AIAPIKeys); // get an instance of the above or a sub-class, whatever is registered with highest priority
    if (obj)
        return obj.GetAPIKey(AIDriverName);
    else
        throw new Error('Could not instantiate AIAPIKeys class');
}
/**
 * Resolves the API key to use for ONE AI driver class.
 *
 * A shape for handing a *scoped* key-resolution capability to code that spends an AI key without
 * handing over the key list itself. A holder can ask for the one driver class it needs; it cannot
 * enumerate the run's credentials, and whoever built the resolver decides whether to answer.
 * Realtime uses it. `@memberjunction/actions-base` declares the same signature separately as
 * `RuntimeAPIKeyResolver` (it does not depend on this package), and the prompt runner still takes
 * the key list (`AIPromptParams.apiKeys`).
 *
 * `undefined` means "no key for that driver class" — which is also how a deliberate refusal reads,
 * so a caller treats both the same way: fall back to the platform key, or skip that vendor. Under a
 * `'RuntimeOnly'` {@link AICredentialScope} the caller must skip it — falling back is what the scope forbids.
 *
 * Build one with {@link MakeAIAPIKeyResolver}.
 */
export type AIAPIKeyResolver = (driverClass: string) => string | undefined;

/**
 * Builds an {@link AIAPIKeyResolver} over a runtime key list: the list's key for the driver class
 * first, then the platform (environment) key — the same precedence as `GetAIAPIKey`. For prompts
 * that is only the legacy tier: `AIPromptRunner` tries MJ Credentials first (a per-request
 * `credentialId`, then `AICredentialBinding`s, then the vendor's default credential) and reaches
 * this order only when none of them resolves. This resolver never consults credentials.
 *
 * Pass the run's `apiKeys` and the resolver honours a customer's own credentials; pass nothing and
 * it is exactly the platform lookup, so a caller never has to special-case "this run has no keys".
 *
 * A caller with its own platform-key seam should layer run keys over that seam rather than use this
 * resolver, whose environment fallback would answer first and bypass the seam.
 *
 * @param apiKeys The runtime keys for a run, if any (`ExecuteAgentParams.apiKeys`).
 * @param verbose Log which source answered — never the key itself.
 * @param scope `'RuntimeOnly'` drops the environment fallback (`ExecuteAgentParams.CredentialScope`).
 */
export function MakeAIAPIKeyResolver(apiKeys?: AIAPIKey[], verbose?: boolean, scope: AICredentialScope = 'Any'): AIAPIKeyResolver {
    return (driverClass: string): string | undefined => GetAIAPIKey(driverClass, apiKeys, verbose, scope) || undefined;
}

/**
 * Formats decrypted `MJ: Credentials` field values into the string passed to an AI model driver
 * constructor (`BaseModel(apiKey)`).
 *
 * - Single-field `API Key` credentials (`{ apiKey: "..." }`, or objects whose only non-empty field
 *   is `apiKey`) unwrap to the trimmed raw key string so standard SDK drivers (`GeminiLLM`,
 *   `GeminiEmbedding`, `GeminiRealtime`, `OpenAILLM`, `AnthropicLLM`, etc.) receive the exact same
 *   bare key they receive from `AI_VENDOR_API_KEY__*`. If the trimmed value itself starts with `'{'`,
 *   the JSON envelope is preserved so JSON-aware parsers (`ParseSystemOneCredential`,
 *   `ParseOpenAICompatibleCredential`, `GeminiSpeechToText`) unwrap the outer object without
 *   misinterpreting the key text as a credential envelope.
 * - Multi-field credentials (e.g., Vertex AI `Google Cloud Platform`, `AWS IAM`, `Azure Service
 *   Principal`, or `API Key with Endpoint` with a non-empty `endpoint`) stay JSON-encoded so
 *   multi-field drivers can parse every field.
 * - Non-object/array inputs and empty objects (or objects whose fields are all null/empty/whitespace)
 *   return `''` rather than a truthy `'{}'` or `'{"apiKey":""}'` sentinel that would bypass fallback
 *   checks.
 *
 * @param values The decrypted credential field map returned by `CredentialEngine.getCredential()`.
 * @returns The bare API key for single-field `apiKey` credentials, JSON for multi-field
 *          credentials, or `''` when no non-empty values are present.
 */
export function FormatCredentialValuesForAIDriver(values: Record<string, string>): string {
    if (!values || typeof values !== 'object' || Array.isArray(values)) {
        return '';
    }
    const nonEmptyEntries = Object.entries(values).filter(
        ([, value]) => value != null && (typeof value !== 'string' || value.trim().length > 0)
    );
    if (nonEmptyEntries.length === 0) {
        return '';
    }
    if (nonEmptyEntries.length === 1 && nonEmptyEntries[0][0] === 'apiKey' && typeof nonEmptyEntries[0][1] === 'string') {
        const trimmed = nonEmptyEntries[0][1].trim();
        if (!trimmed.startsWith('{')) {
            return trimmed;
        }
    }
    return JSON.stringify(values);
}
