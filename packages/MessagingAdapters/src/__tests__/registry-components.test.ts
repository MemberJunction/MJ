/**
 * Unit tests for registry-components.ts — a report spec that points to a component registry,
 * made into a spec that holds the code of all its components.
 * The registry client and the registry records are replaced with fakes.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { UserInfo } from '@memberjunction/core';
import { EmbedRegistryComponents } from '../base/registry-components.js';

interface FetchRequest { registry: string; namespace: string; name: string; version?: string; userEmail?: string }

const registry = vi.hoisted(() => ({
    records: [{ ID: 'reg-skip', Name: 'Skip', URI: 'https://skip.example.com/registry', Status: 'Active' }],
    /** The specs the fake registry holds, by `namespace/name`. */
    specs: new Map<string, ComponentSpec>(),
    requests: [] as FetchRequest[],
    clients: [] as Array<{ record: unknown; contextUser: unknown }>,
}));

vi.mock('@memberjunction/component-registry-client-sdk', () => ({
    CreateComponentRegistryClient: async (record: unknown, _settings: unknown, contextUser: unknown) => {
        registry.clients.push({ record, contextUser });
        return {
            GetComponent: async (request: FetchRequest) => {
                registry.requests.push(request);
                const spec = registry.specs.get(`${request.namespace}/${request.name}`);
                if (!spec) {
                    throw new Error(`Component not found: ${request.name}`);
                }
                return spec;
            },
        };
    },
}));

vi.mock('@memberjunction/core-entities', () => ({
    ComponentMetadataEngine: {
        Instance: {
            Config: async () => undefined,
            get ComponentRegistries() { return registry.records; },
        },
    },
}));

const sender = { ID: 'user-alice', Email: 'alice@example.com' } as UserInfo;

function registryReference(namespace: string, name: string): ComponentSpec {
    return { name, location: 'registry', registry: 'Skip', namespace, version: '1.0.0' } as ComponentSpec;
}

beforeEach(() => {
    registry.specs.clear();
    registry.requests = [];
    registry.clients = [];
});

describe('EmbedRegistryComponents', () => {
    it('replaces a registry report and its registry children with the specs from the registry', async () => {
        const header = { name: 'KPIHeader', location: 'embedded', code: 'function KPIHeader() {}' } as ComponentSpec;
        registry.specs.set('operations/ai-agents/AgentsByStatus', {
            ...registryReference('operations/ai-agents', 'AgentsByStatus'),
            code: 'function AgentsByStatus() {}',
            dependencies: [header, registryReference('Generic/UI/Table', 'DataGrid')],
        } as ComponentSpec);
        registry.specs.set('Generic/UI/Table/DataGrid', {
            ...registryReference('Generic/UI/Table', 'DataGrid'),
            code: 'function DataGrid() {}',
        } as ComponentSpec);

        const result = await EmbedRegistryComponents(registryReference('operations/ai-agents', 'AgentsByStatus'), sender);

        expect(result.location).toBe('embedded');
        expect(result.code).toBe('function AgentsByStatus() {}');
        expect(result.dependencies?.[0]).toBe(header);
        expect(result.dependencies?.[1]).toMatchObject({ name: 'DataGrid', location: 'embedded', code: 'function DataGrid() {}' });
        expect(registry.requests).toEqual([
            { registry: 'Skip', namespace: 'operations/ai-agents', name: 'AgentsByStatus', version: '1.0.0', userEmail: 'alice@example.com' },
            { registry: 'Skip', namespace: 'Generic/UI/Table', name: 'DataGrid', version: '1.0.0', userEmail: 'alice@example.com' },
        ]);
        expect(registry.clients[0]).toEqual({ record: registry.records[0], contextUser: sender });
    });

    it('refuses a registry component that contains itself', async () => {
        registry.specs.set('operations/ai-agents/Loop', {
            ...registryReference('operations/ai-agents', 'Loop'),
            code: 'function Loop() {}',
            dependencies: [registryReference('operations/ai-agents', 'Loop')],
        } as ComponentSpec);

        await expect(EmbedRegistryComponents(registryReference('operations/ai-agents', 'Loop'), sender))
            .rejects.toThrow(/contains itself/);
    });
});
