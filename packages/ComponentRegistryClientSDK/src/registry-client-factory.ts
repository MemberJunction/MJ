import { LogStatus, UserInfo } from '@memberjunction/core';
import type { MJComponentRegistryEntity } from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { ComponentRegistryClient } from './ComponentRegistryClient';
import { ComponentRegistryClientConfig, RetryPolicy } from './types';

/** The fields of a `MJ: Component Registries` record that a client needs. */
export type ComponentRegistryRecord = Pick<MJComponentRegistryEntity, 'ID' | 'Name' | 'URI'>;

/** Settings for one registry, as in the `componentRegistries` list of `mj.config.cjs`. */
export type ComponentRegistrySettings = Partial<Omit<ComponentRegistryClientConfig, 'baseUrl' | 'retryPolicy'>>
    & Partial<Record<'retryPolicy', Partial<RetryPolicy>>>;

const DEFAULT_TIMEOUT_MS = 30_000; // 30 s, the client's own default request timeout

/** Three tries with exponential backoff from 1 s up to 10 s, the client's own default policy. */
const DEFAULT_RETRY_POLICY: RetryPolicy = { maxRetries: 3, initialDelay: 1000, maxDelay: 10000, backoffMultiplier: 2 };

/**
 * Returns the base URI of a registry: the `REGISTRY_URI_OVERRIDE_<NAME>` environment variable when
 * set, else the record's URI. `<NAME>` is the registry name in upper case, with each character that
 * is not a letter or a digit changed to `_`.
 */
export function GetComponentRegistryURI(registry: ComponentRegistryRecord): string {
    if (!registry.Name) {
        return registry.URI || '';
    }
    const envVarName = `REGISTRY_URI_OVERRIDE_${registry.Name.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`;
    const override = process.env[envVarName];
    if (override) {
        LogStatus(`Using URI override for registry ${registry.Name}: ${override}`);
        return override;
    }
    return registry.URI || '';
}

/**
 * Makes a client for a registry record. The API key comes from the first of:
 * `REGISTRY_API_KEY_<ID>`, `REGISTRY_API_KEY_<NAME>`, `settings.apiKey`, or the credential
 * "Component Registry: <Name>" in the credential store, read as `contextUser`. Without a key the
 * client is not authenticated.
 */
export async function CreateComponentRegistryClient(
    registry: ComponentRegistryRecord,
    settings?: ComponentRegistrySettings,
    contextUser?: UserInfo
): Promise<ComponentRegistryClient> {
    const apiKey = process.env[`REGISTRY_API_KEY_${registry.ID.replace(/-/g, '_').toUpperCase()}`]
        || process.env[`REGISTRY_API_KEY_${registry.Name?.replace(/-/g, '_').toUpperCase()}`]
        || settings?.apiKey
        || await readApiKeyFromCredentialStore(registry, contextUser);
    return new ComponentRegistryClient({
        baseUrl: GetComponentRegistryURI(registry),
        apiKey,
        timeout: settings?.timeout || DEFAULT_TIMEOUT_MS,
        retryPolicy: {
            maxRetries: settings?.retryPolicy?.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries,
            initialDelay: settings?.retryPolicy?.initialDelay ?? DEFAULT_RETRY_POLICY.initialDelay,
            maxDelay: settings?.retryPolicy?.maxDelay ?? DEFAULT_RETRY_POLICY.maxDelay,
            backoffMultiplier: settings?.retryPolicy?.backoffMultiplier ?? DEFAULT_RETRY_POLICY.backoffMultiplier,
        },
        headers: settings?.headers,
    });
}

/** Returns the API key from the credential "Component Registry: <Name>", or `undefined` when there is none or the store cannot be read. */
async function readApiKeyFromCredentialStore(registry: ComponentRegistryRecord, contextUser?: UserInfo): Promise<string | undefined> {
    try {
        await CredentialEngine.Instance.Config(false, contextUser);
        const resolved = await CredentialEngine.Instance.getCredential<{ apiKey: string }>(
            `Component Registry: ${registry.Name}`,
            { contextUser, subsystem: 'ComponentRegistry' }
        );
        return resolved?.values?.apiKey || undefined;
    } catch {
        return undefined;
    }
}
