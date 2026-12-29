/**
 * @fileoverview Browser-safe generalized Graph Contributor contracts, registry, and
 * Related-Context federation DTOs.
 *
 * MemberJunction exposes ONE generalized Graph Engine (`MJ: Graphs`, `MJ: Graph Concepts`,
 * `MJ: Graph Edges`, `MJ: Graph Edge Providers`). A user's personal graph is simply a
 * user-scoped `MJ: Graphs` partition (`ScopeEntityID = 'MJ: Users'`, `ScopeRecordID = user.ID`).
 *
 * Applications (Unified Inbox, Notetaker, Library/Docs, Chat, BizApps) plug into the
 * generalized Graph Engine by subclassing {@link BaseGraphContributor} and registering via
 * `@RegisterClass(BaseGraphContributor, '<ContributorKey>')` and/or
 * {@link GraphContributorRegistry.Instance.RegisterContributor}.
 *
 * @module @memberjunction/core-entities
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { BaseSingleton, MJGlobal, RequiresSubclass } from '@memberjunction/global';
import type { MJGraphEdgeEntity } from '../generated/entity_subclasses';
import type { GraphNodeRef } from './BaseGraphEdgeProvider';
import {
    RegisterPersonalPrivateEntities,
    RegisterPersonalPrivateEntityDiscoveryHook,
} from './PersonalGraphHelpers';

/** Canonical directed federation edge type names seeded in `MJ: Graph Edge Types`. */
export const GRAPH_FEDERATION_EDGE_TYPES = Object.freeze({
    SimilarIssue: 'SimilarIssue',
    ReferencedDocument: 'ReferencedDocument',
    GoverningPolicy: 'GoverningPolicy',
    PriorCommitment: 'PriorCommitment',
    ExternalDocument: 'ExternalDocument',
    SameCustomer: 'SameCustomer',
    CandidateRelated: 'CandidateRelated',
    ConfirmedRelated: 'ConfirmedRelated',
} as const);

/** Concept type name used for lightweight user-scoped pointers to untracked external storage files. */
export const EXTERNAL_DOCUMENT_CONCEPT_TYPE_NAME = 'ExternalDocument';

/** Polymorphic source anchor passed to graph contributors and related-context queries. */
export interface GraphContributorSourceRef {
    readonly EntityName: string;
    readonly RecordID: string;
    readonly EntityID?: string;
}

/**
 * Specification for a derived {@link BaseGraphEdgeProvider} automatically attached when a
 * user-scoped graph (`ScopeEntityID = 'MJ: Users'`) is provisioned.
 */
export interface GraphContributorDerivedEdgeProviderSpec {
    readonly DriverClass: string;
    readonly Name: string;
    readonly Description: string;
    readonly DefaultConfiguration: Record<string, unknown>;
    readonly Sequence: number;
    /** When true, failing to register or load this provider fails provisioning; otherwise best-effort. */
    readonly Required?: boolean;
}

/**
 * PII-scrubbed query context extracted by a {@link BaseGraphContributor} from a source record
 * (for example an Inbox thread or Notetaker session) to drive Stage 1 Universal Search recall
 * and Stage 2 Decision-Model classification.
 */
export interface GraphContributorQueryContext {
    readonly ContributorKey: string;
    readonly Source: GraphContributorSourceRef;
    readonly Title: string;
    readonly SemanticQuery: string;
    readonly LexicalQuery: string;
    readonly Excerpt: string;
    readonly SeedNodes: readonly GraphNodeRef[];
    readonly AlreadyLinkedKeys: readonly string[];
    readonly Metadata?: Record<string, string | number | boolean | null>;
}

/** Target backing store for 3-Target Outbound Federation (A: Shared/Canon, B: Entity Row, C: Artifact/Storage). */
export type RelatedContextTargetKind =
    | 'CanonConcept'
    | 'SharedGraphConcept'
    | 'EntityRecord'
    | 'Artifact'
    | 'TrackedFile'
    | 'ExternalStorageFile'
    | 'PersonalMemory'
    | 'OwnPrivateItem';

/** Decision-Model relation classification mapped 1:1 onto directed storable `MJ: Graph Edge Types` (+ `Noise`). */
export type RelatedContextRelationType =
    | 'SimilarIssue'
    | 'ReferencedDocument'
    | 'SameCustomer'
    | 'GoverningPolicy'
    | 'PriorCommitment'
    | 'ConfirmedRelated'
    | 'CandidateRelated'
    | 'Noise';

/** UI presentation grouping for classified related context. */
export type RelatedContextSection =
    | 'SimilarIssues'
    | 'RelatedDocsAndStorage'
    | 'PoliciesAndCanon'
    | 'PersonalMemory';

/** Epistemic provenance badge surfaced to users and agents. */
export type RelatedContextEpistemicTier =
    | 'GovernedCanon'
    | 'SharedRecord'
    | 'OwnItem'
    | 'PersonalMemory';

/** Raw Stage 1 recall candidate fed into the Stage 2 Decision Model reranker. */
export interface RelatedContextCandidate {
    readonly EntityName: string;
    readonly RecordID: string;
    readonly EntityID?: string;
    readonly Title: string;
    readonly Snippet: string;
    readonly SourceLane: 'Vector' | 'FullText' | 'Entity' | 'Storage' | 'Graph' | 'PersonalGraph' | 'ContributorPrivate';
    readonly TargetKind: RelatedContextTargetKind;
    readonly RawScore: number;
    readonly ContributorKey?: string;
    readonly EntityIcon?: string | null;
    readonly EntityDisplayName?: string;
    readonly GraphID?: string | null;
    readonly GraphName?: string | null;
    readonly ConceptID?: string | null;
    readonly StorageAccountID?: string | null;
    readonly StorageObjectID?: string | null;
    readonly StoragePath?: string | null;
    readonly StorageContentType?: string | null;
    readonly EdgeID?: string | null;
    readonly EdgeStatus?: MJGraphEdgeEntity['Status'] | null;
    readonly EdgeTypeName?: string | null;
    readonly Weight?: number | null;
    readonly Rationale?: string | null;
    readonly Metadata?: Record<string, string | number | boolean | null>;
}

/** Stage 2 classified & ranked related-context item returned to UI surfaces and agents. */
export interface RelatedContextItem {
    readonly Key: string;
    readonly EntityName: string;
    readonly RecordID: string;
    readonly EntityID?: string;
    readonly Title: string;
    readonly Snippet: string;
    readonly TargetKind: RelatedContextTargetKind;
    readonly RelationType: Exclude<RelatedContextRelationType, 'Noise'>;
    readonly Section: RelatedContextSection;
    readonly EpistemicTier: RelatedContextEpistemicTier;
    readonly Confidence: number;
    readonly Rationale: string;
    readonly IsConfirmed: boolean;
    readonly IsPrivate: boolean;
    readonly SourceLanes: readonly string[];
    readonly EntityIcon?: string | null;
    readonly EntityDisplayName?: string;
    readonly GraphID?: string | null;
    readonly GraphName?: string | null;
    readonly StorageAccountID?: string | null;
    readonly StorageObjectID?: string | null;
    readonly StoragePath?: string | null;
    readonly StorageContentType?: string | null;
    readonly EdgeID?: string | null;
    readonly EdgeTypeName?: string | null;
    readonly Weight?: number | null;
    readonly ContributorKey?: string | null;
}

/** Wire input for `Graph.GetRelatedContext`. */
export interface GetRelatedContextInput {
    readonly SourceEntityName: string;
    readonly SourceRecordID: string;
    readonly ContributorKey?: string;
    readonly QueryOverride?: string;
    readonly MaxResults?: number;
    readonly ExcludeLinkedKeys?: readonly string[];
    readonly IncludePersonalMemory?: boolean;
    readonly BypassCache?: boolean;
}

/** Wire output for `Graph.GetRelatedContext`. */
export interface GetRelatedContextOutput {
    readonly Success: boolean;
    readonly SourceEntityName: string;
    readonly SourceRecordID: string;
    readonly UserGraphID: string | null;
    readonly Items: readonly RelatedContextItem[];
    readonly FilteredNoiseCount: number;
    readonly ClassifierModelUsed: string | null;
    readonly ElapsedMs: number;
    readonly FromCache: boolean;
    readonly ErrorMessage?: string;
}

/** Wire input for `Graph.ConfirmRelatedContext`. */
export interface ConfirmRelatedContextInput {
    readonly SourceEntityName: string;
    readonly SourceRecordID: string;
    readonly TargetEntityName: string;
    readonly TargetRecordID: string;
    readonly TargetKind: RelatedContextTargetKind;
    readonly EdgeTypeName?: Exclude<RelatedContextRelationType, 'Noise' | 'CandidateRelated'>;
    readonly Title?: string;
    readonly Rationale?: string;
    readonly Confidence?: number;
    readonly ContributorKey?: string;
    readonly StorageAccountID?: string | null;
    readonly StorageObjectID?: string | null;
    readonly StoragePath?: string | null;
    readonly StorageContentType?: string | null;
    readonly SourceLanes?: readonly string[];
}

/** Wire output for `Graph.ConfirmRelatedContext`. */
export interface ConfirmRelatedContextOutput {
    readonly Success: boolean;
    readonly GraphID: string | null;
    readonly EdgeID: string | null;
    readonly EdgeTypeName: string | null;
    readonly PointerConceptID?: string | null;
    readonly Weight: number;
    readonly Status: MJGraphEdgeEntity['Status'] | null;
    readonly ErrorMessage?: string;
}

/** Wire input for `Graph.DismissRelatedContext`. */
export interface DismissRelatedContextInput {
    readonly SourceEntityName: string;
    readonly SourceRecordID: string;
    readonly TargetEntityName: string;
    readonly TargetRecordID: string;
    readonly TargetKind?: RelatedContextTargetKind;
    readonly Title?: string;
    readonly ContributorKey?: string;
    readonly StorageAccountID?: string | null;
    readonly StorageObjectID?: string | null;
    readonly StoragePath?: string | null;
    readonly Reason?: string;
}

/** Wire output for `Graph.DismissRelatedContext`. */
export interface DismissRelatedContextOutput {
    readonly Success: boolean;
    readonly GraphID: string | null;
    readonly EdgeID: string | null;
    readonly Status: MJGraphEdgeEntity['Status'] | null;
    readonly ErrorMessage?: string;
}

/** Wire input for `Graph.RecordContext`. */
export interface RecordGraphContextInput {
    readonly ConceptName?: string;
    readonly ConceptDescription?: string;
    readonly ConceptTypeName?: string;
    readonly Specification?: string;
    readonly Synonyms?: string;
    readonly SourceEntityName?: string;
    readonly SourceRecordID?: string;
    readonly TargetEntityName?: string;
    readonly TargetRecordID?: string;
    readonly EdgeTypeName?: string;
    readonly EdgeDescription?: string;
    readonly Weight?: number;
    readonly Confidence?: number;
    readonly Origin?: MJGraphEdgeEntity['Origin'];
    readonly Status?: MJGraphEdgeEntity['Status'];
    readonly Attributes?: Record<string, unknown>;
}

/** Wire output for `Graph.RecordContext`. */
export interface RecordGraphContextOutput {
    readonly Success: boolean;
    readonly GraphID: string | null;
    readonly ConceptID: string | null;
    readonly EdgeID: string | null;
    readonly ErrorMessage?: string;
}

/**
 * Abstract contract for application plugins contributing context to MJ's generalized Graph Engine.
 * Register concrete subclasses with `@RegisterClass(BaseGraphContributor, '<ContributorKey>')`.
 */
@RequiresSubclass()
export abstract class BaseGraphContributor {
    /** Unique contributor identifier (e.g., `'Inbox'`, `'Notetaker'`, `'Library'`). */
    public abstract readonly ContributorKey: string;
    /** Entity names this contributor can extract source query context from (e.g., `['MJ: Inbox Threads']`). */
    public abstract readonly SourceEntityNames: readonly string[];
    /** User-private entities registered automatically with {@link RegisterPersonalPrivateEntities}. */
    public readonly PrivateEntityNames: readonly string[] = [];
    /** Optional derived edge provider specification auto-attached when a user-scoped graph is provisioned. */
    public readonly DerivedEdgeProvider?: GraphContributorDerivedEdgeProviderSpec;

    /**
     * Extracts a PII-scrubbed query context and seed references for `source` as `contextUser`.
     * Return `null` when `source` does not exist or is unreadable to `contextUser`.
     */
    public abstract ExtractQueryContext(
        source: GraphContributorSourceRef,
        contextUser: UserInfo,
        provider: IMetadataProvider,
    ): Promise<GraphContributorQueryContext | null>;

    /**
     * Optional contributor-specific private similarity search strictly over `contextUser`'s own
     * authorized items (for example pre-filtered caller Inbox threads or private Notetaker transcripts).
     */
    public async SearchOwnPrivateItems?(
        query: GraphContributorQueryContext,
        contextUser: UserInfo,
        provider: IMetadataProvider,
        maxResults: number,
    ): Promise<RelatedContextCandidate[]>;
}

const DEFAULT_INBOX_DERIVED_EDGE_PROVIDER_SPEC: GraphContributorDerivedEdgeProviderSpec = Object.freeze({
    DriverClass: 'InboxEntityLinkEdgeProvider',
    Name: 'Personal Inbox Entity Links',
    Description: 'Projects confirmed/active personal Inbox entity links as derived outbound edges.',
    DefaultConfiguration: { EdgeType: 'Mentions', ConfirmedOnly: false },
    Sequence: 10,
    Required: true,
});

/**
 * Process-wide singleton registry for {@link BaseGraphContributor} plugins.
 * Extends {@link BaseSingleton} so duplicate module bundles share a single registry.
 */
export class GraphContributorRegistry extends BaseSingleton<GraphContributorRegistry> {
    private readonly contributorsByKey = new Map<string, BaseGraphContributor>();
    private readonly discoveredClassFactoryKeys = new Set<string>();
    private lastClassFactoryRegCount = -1;
    private isDiscovering = false;

    public constructor() {
        super();
    }

    public static get Instance(): GraphContributorRegistry {
        return GraphContributorRegistry.getInstance<GraphContributorRegistry>();
    }

    /**
     * Registers a contributor instance by its {@link BaseGraphContributor.ContributorKey} and
     * automatically registers all of its {@link BaseGraphContributor.PrivateEntityNames}.
     */
    public RegisterContributor(contributor: BaseGraphContributor): void {
        const key = contributor.ContributorKey?.trim().toLowerCase();
        if (!key) {
            return;
        }
        this.contributorsByKey.set(key, contributor);
        if (contributor.PrivateEntityNames.length > 0) {
            RegisterPersonalPrivateEntities(contributor.PrivateEntityNames);
        }
    }

    /** Unregisters a contributor by key (primarily for isolated tests). */
    public UnregisterContributor(contributorKey: string): boolean {
        const key = contributorKey?.trim().toLowerCase();
        if (!key) {
            return false;
        }
        return this.contributorsByKey.delete(key);
    }

    /** Clears all explicitly registered contributors and resets ClassFactory discovery (tests only). */
    public Clear(): void {
        this.contributorsByKey.clear();
        this.discoveredClassFactoryKeys.clear();
        this.lastClassFactoryRegCount = -1;
    }

    /** Resolves a registered contributor by key (case-insensitive), discovering ClassFactory plugins lazily. */
    public GetContributor(contributorKey: string): BaseGraphContributor | null {
        this.ensureClassFactoryDiscovered();
        const key = contributorKey?.trim().toLowerCase();
        if (!key) {
            return null;
        }
        return this.contributorsByKey.get(key) ?? null;
    }

    /** Returns every registered contributor supporting `entityName` (case-insensitive). */
    public GetContributorsForEntity(entityName: string): readonly BaseGraphContributor[] {
        this.ensureClassFactoryDiscovered();
        const target = entityName?.trim().toLowerCase();
        if (!target) {
            return [];
        }
        const matched: BaseGraphContributor[] = [];
        for (const contributor of this.contributorsByKey.values()) {
            if (contributor.SourceEntityNames.some((n) => n.trim().toLowerCase() === target)) {
                matched.push(contributor);
            }
        }
        return matched;
    }

    /** Returns all registered contributors. */
    public GetAllContributors(): readonly BaseGraphContributor[] {
        this.ensureClassFactoryDiscovered();
        return Array.from(this.contributorsByKey.values());
    }

    /**
     * Returns all derived edge provider specifications to attach to user-scoped graphs,
     * merging the built-in `InboxEntityLinkEdgeProvider` spec with any registered contributors.
     */
    public GetDerivedEdgeProviderSpecs(): readonly GraphContributorDerivedEdgeProviderSpec[] {
        this.ensureClassFactoryDiscovered();
        const builtinKey = DEFAULT_INBOX_DERIVED_EDGE_PROVIDER_SPEC.DriverClass.toLowerCase();
        const byDriver = new Map<string, GraphContributorDerivedEdgeProviderSpec>();
        byDriver.set(builtinKey, DEFAULT_INBOX_DERIVED_EDGE_PROVIDER_SPEC);
        for (const contributor of this.contributorsByKey.values()) {
            const spec = contributor.DerivedEdgeProvider;
            const driverKey = spec?.DriverClass?.trim().toLowerCase();
            if (!driverKey || driverKey === builtinKey) {
                // Built-in required Inbox derived edge provider spec cannot be downgraded by plugins.
                continue;
            }
            byDriver.set(driverKey, spec!);
        }
        return Array.from(byDriver.values()).sort((a, b) => a.Sequence - b.Sequence);
    }

    /** Discovers any newly registered `@RegisterClass(BaseGraphContributor, ...)` plugins lazily and incrementally. */
    public SyncClassFactoryContributors(): void {
        this.ensureClassFactoryDiscovered();
    }

    private ensureClassFactoryDiscovered(): void {
        if (this.isDiscovering) {
            return;
        }
        const regs = MJGlobal.Instance.ClassFactory.GetAllRegistrations(BaseGraphContributor);
        if (regs.length === this.lastClassFactoryRegCount) {
            return;
        }
        this.isDiscovering = true;
        try {
            let allSucceeded = true;
            for (const reg of regs) {
                const key = reg.Key?.trim();
                const lowerKey = key?.toLowerCase();
                if (!key || !lowerKey || this.contributorsByKey.has(lowerKey) || this.discoveredClassFactoryKeys.has(lowerKey)) {
                    continue;
                }
                try {
                    const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseGraphContributor>(
                        BaseGraphContributor,
                        key,
                    );
                    if (instance) {
                        this.discoveredClassFactoryKeys.add(lowerKey);
                        this.RegisterContributor(instance);
                    }
                } catch {
                    // Isolate faulty contributor instantiation so remaining contributors still register private entities.
                    allSucceeded = false;
                }
            }
            if (allSucceeded) {
                this.lastClassFactoryRegCount = regs.length;
            }
        } finally {
            this.isDiscovering = false;
        }
    }
}

// Wire synchronous discovery hook so IsPrivatePersonalEntityName() sees @RegisterClass contributors before first boundary check.
RegisterPersonalPrivateEntityDiscoveryHook(() => {
    GraphContributorRegistry.Instance.SyncClassFactoryContributors();
});
