/**
 * @module @memberjunction/messaging-adapters
 * @description Makes a component spec that points to a component registry into a spec that holds
 * the code of all its components, so a headless browser can run it without MJ's GraphQL API.
 */

import { UserInfo } from '@memberjunction/core';
import { ComponentMetadataEngine } from '@memberjunction/core-entities';
import { ComponentRegistryClient, CreateComponentRegistryClient } from '@memberjunction/component-registry-client-sdk';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';

/**
 * Returns the spec with each registry reference in its tree replaced by the full spec from that
 * registry, marked `embedded`. A spec that holds no registry reference is returned as it is.
 * The registries are read as `contextUser`, with the same address and API key rules as MJ Explorer.
 *
 * @throws When a registry is not active, a component cannot be fetched, or a component contains itself.
 */
export function EmbedRegistryComponents(spec: ComponentSpec, contextUser: UserInfo): Promise<ComponentSpec> {
    return new RegistryComponentEmbedder(contextUser).Embed(spec, []);
}

/** Fetches the registry components of one spec tree. Each registry and each component is fetched once. */
class RegistryComponentEmbedder {
    private clients = new Map<string, Promise<ComponentRegistryClient>>();
    private fetches = new Map<string, Promise<ComponentSpec>>();

    constructor(private readonly contextUser: UserInfo) {}

    /** Embeds `spec` and its children. `ancestorKeys` are the registry components above it in the tree. */
    public async Embed(spec: ComponentSpec, ancestorKeys: string[]): Promise<ComponentSpec> {
        const registryName = registryOf(spec);
        if (!registryName) {
            return this.embedChildren(spec, ancestorKeys);
        }
        const key = `${registryName}|${namespaceOf(spec)}|${spec.name}|${versionOf(spec)}`;
        if (ancestorKeys.includes(key)) {
            throw new Error(`Registry component "${spec.name}" contains itself`);
        }
        const fetched = await this.fetchOnce(key, registryName, spec);
        return this.embedChildren({ ...fetched, location: 'embedded' }, [...ancestorKeys, key]);
    }

    /** Returns `spec` with embedded children, or `spec` itself when no child changed. */
    private async embedChildren(spec: ComponentSpec, ancestorKeys: string[]): Promise<ComponentSpec> {
        const children = spec.dependencies ?? [];
        const embedded = await Promise.all(children.map((child) => this.Embed(child, ancestorKeys)));
        return embedded.every((child, index) => child === children[index]) ? spec : { ...spec, dependencies: embedded };
    }

    private fetchOnce(key: string, registryName: string, reference: ComponentSpec): Promise<ComponentSpec> {
        let fetch = this.fetches.get(key);
        if (!fetch) {
            fetch = this.fetch(registryName, reference);
            this.fetches.set(key, fetch);
        }
        return fetch;
    }

    private async fetch(registryName: string, reference: ComponentSpec): Promise<ComponentSpec> {
        const client = await this.clientFor(registryName);
        return client.GetComponent({
            registry: registryName,
            namespace: namespaceOf(reference),
            name: reference.name,
            version: versionOf(reference),
            userEmail: this.contextUser.Email,
        });
    }

    private clientFor(registryName: string): Promise<ComponentRegistryClient> {
        let client = this.clients.get(registryName);
        if (!client) {
            client = this.createClient(registryName);
            this.clients.set(registryName, client);
        }
        return client;
    }

    private async createClient(registryName: string): Promise<ComponentRegistryClient> {
        const engine = ComponentMetadataEngine.Instance;
        await engine.Config(false, this.contextUser);
        const record = engine.ComponentRegistries?.find((r) => r.Name === registryName && r.Status === 'Active');
        if (!record) {
            throw new Error(`Component registry "${registryName}" is not active or does not exist`);
        }
        return CreateComponentRegistryClient(record, undefined, this.contextUser);
    }
}

/** The registry name of a registry reference, or `null` for a spec that holds its code. */
function registryOf(spec: ComponentSpec): string | null {
    return spec.location === 'registry' && spec.registry ? spec.registry : null;
}

/** True when the spec points to a component in a component registry instead of holding its code. */
export function IsRegistryReference(spec: ComponentSpec): boolean {
    return registryOf(spec) !== null;
}

/** The namespace MJ Explorer uses when a reference has none. */
function namespaceOf(spec: ComponentSpec): string {
    return spec.namespace || 'Global';
}

/** The version MJ Explorer uses when a reference has none. */
function versionOf(spec: ComponentSpec): string {
    return spec.version || 'latest';
}
