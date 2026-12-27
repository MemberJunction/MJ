/**
 * @fileoverview Registry absorbing all 27 Core MJ world seeder modules from
 * `packages/IntegrationTests/world/*.mjs` with explicit IDs, exported-symbol metadata,
 * and `noTeardown` execution semantics.
 * @module @memberjunction/testing-integration
 */

import { BaseSingleton } from '@memberjunction/global';
import { ResolveNoTeardown } from '../IntegrationTestDriver';
import type {
    WorldModuleDescriptor,
    WorldModuleRunOptions,
    WorldModuleRunResult,
} from './types';

/** Default manifest layer slug for Core MJ world seeders. */
const DEFAULT_MANIFEST_LAYER = 'core-mj';

/** Canonical descriptors for all 27 Core MJ world seeders under `packages/IntegrationTests/world/`. */
export const CORE_MJ_WORLD_MODULES: readonly WorldModuleDescriptor[] = [
    {
        Id: 'core-mj/brand-core',
        FileName: 'brand-core-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/brand-core-world.mjs',
        Domain: 'web-studio',
        Description: 'Deterministic multi-brand domain seed fixtures for BrandKitEngine caching, versioning, and pinning.',
        ExportedSymbols: ['BRAND_CORE_WORLD', 'countSeededBrandCoreWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededBrandCoreWorldRecords',
    },
    {
        Id: 'core-mj/browser-extension',
        FileName: 'browser-extension-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/browser-extension-world.mjs',
        Domain: 'browser-extension',
        Description: 'Deterministic multi-entity seed fixtures for Browser Extension cross-stack context braiding checks.',
        ExportedSymbols: ['BROWSER_EXTENSION_WORLD', 'countSeededBrowserExtensionWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededBrowserExtensionWorldRecords',
    },
    {
        Id: 'core-mj/coagent-prompt-run-rls',
        FileName: 'coagent-prompt-run-rls-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/coagent-prompt-run-rls-world.mjs',
        Domain: 'security',
        Description: 'Fixtures for co-agent AIPromptRun persistence and usage/cost rollup under RLS enforcement.',
        ExportedSymbols: ['COAGENT_PROMPT_RUN_RLS_WORLD', 'countSeededCoAgentRlsWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededCoAgentRlsWorldRecords',
    },
    {
        Id: 'core-mj/comms-v2',
        FileName: 'comms-v2-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/comms-v2-world.mjs',
        Domain: 'communication',
        Description: 'Multi-entity fixtures for Communications V2 and BaseCommunicationConsentBridge integration verification.',
        ExportedSymbols: ['COMMS_V2_WORLD', 'countSeededCommsV2WorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededCommsV2WorldRecords',
    },
    {
        Id: 'core-mj/data-explorer-user-views',
        FileName: 'data-explorer-user-views-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/data-explorer-user-views-world.mjs',
        Domain: 'explorer',
        Description: 'Deterministic 26-record domain fixtures for Data Explorer and User Views integration tests.',
        ExportedSymbols: ['DATA_EXPLORER_WORLD', 'countSeededDataExplorerWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'non-rfc4122-ids',
        UuidAuditNote: '45 RFC-4122 UUIDs; 1 placeholder EntityID 10000000-0000-0000-0000-000000000001 (line 255) must be replaced with a deterministic RFC-4122 UUID before emitting to WorldManifest.',
        CountFunctionName: 'countSeededDataExplorerWorldRecords',
    },
    {
        Id: 'core-mj/egress-recording-registration',
        FileName: 'egress-recording-registration-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/egress-recording-registration-world.mjs',
        Domain: 'realtime',
        Description: 'Fixtures for LiveKit egress audio/track primitives and canonical MJStorage registration.',
        ExportedSymbols: ['EGRESS_RECORDING_REGISTRATION_WORLD', 'countSeededEgressRecordingWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededEgressRecordingWorldRecords',
    },
    {
        Id: 'core-mj/guest-waiting-room-and-rls',
        FileName: 'guest-waiting-room-and-rls-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/guest-waiting-room-and-rls-world.mjs',
        Domain: 'meetings',
        Description: 'Fixtures for external guest access, waiting room, moderation, and MagicLink RLS isolation.',
        ExportedSymbols: [
            'GUEST_WAITING_ROOM_AND_RLS_WORLD',
            'countGuestWaitingRoomWorldRecords',
            'SHIPPED_MEETING_RLS_FILTER_IDS',
            'createInMemoryGuestRlsDb',
        ],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countGuestWaitingRoomWorldRecords',
    },
    {
        Id: 'core-mj/livekit-green-room-gallery',
        FileName: 'livekit-green-room-gallery-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/livekit-green-room-gallery-world.mjs',
        Domain: 'meetings',
        Description: 'Fixtures for LiveKit pre-join green room settings and 9/16/25 gallery pagination.',
        ExportedSymbols: ['LIVEKIT_GREEN_ROOM_GALLERY_WORLD', 'countLiveKitGreenRoomGalleryWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countLiveKitGreenRoomGalleryWorldRecords',
    },
    {
        Id: 'core-mj/livekit-media-diagnostics',
        FileName: 'livekit-media-diagnostics-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/livekit-media-diagnostics-world.mjs',
        Domain: 'meetings',
        Description: 'Fixtures for LiveKit adaptive media, noise suppression fallback, device hot-swap, and diagnostics.',
        ExportedSymbols: ['LIVEKIT_MEDIA_DIAGNOSTICS_WORLD', 'countLiveKitMediaDiagnosticsWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countLiveKitMediaDiagnosticsWorldRecords',
    },
    {
        Id: 'core-mj/livekit-protocol',
        FileName: 'livekit-protocol-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/livekit-protocol-world.mjs',
        Domain: 'meetings',
        Description: 'Meeting world fixtures for LiveKit protocol, token security, meeting controls, and transcript sink.',
        ExportedSymbols: ['LIVEKIT_PROTOCOL_WORLD', 'countLiveKitProtocolWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countLiveKitProtocolWorldRecords',
    },
    {
        Id: 'core-mj/livekit-room-registry',
        FileName: 'livekit-room-registry-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/livekit-room-registry-world.mjs',
        Domain: 'meetings',
        Description: 'Fixtures for two-MJAPI multi-instance LiveKit room coordination and optimistic CAS SIP claims.',
        ExportedSymbols: ['LIVEKIT_ROOM_REGISTRY_WORLD', 'countLiveKitRoomRegistryWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countLiveKitRoomRegistryWorldRecords',
    },
    {
        Id: 'core-mj/livekit-screen-share-annotations',
        FileName: 'livekit-screen-share-annotations-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/livekit-screen-share-annotations-world.mjs',
        Domain: 'meetings',
        Description: 'Fixtures for screen share audio, contentHint, share policy, and normalized SVG annotations.',
        ExportedSymbols: ['LIVEKIT_SCREEN_SHARE_ANNOTATIONS_WORLD', 'countLiveKitScreenShareAnnotationsWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countLiveKitScreenShareAnnotationsWorldRecords',
    },
    {
        Id: 'core-mj/marketing-core',
        FileName: 'marketing-core-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/marketing-core-world.mjs',
        Domain: 'web-studio',
        Description: 'Synthetic cross-pillar Northstar Labs world fixture for Marketing Core integration checks.',
        ExportedSymbols: [
            'MARKETING_CORE_DEMO_DOMAIN',
            'MARKETING_CORE_WORLD',
            'marketingCoreWorldSeedTables',
            'countSeededMarketingCoreWorldRecords',
        ],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededMarketingCoreWorldRecords',
    },
    {
        Id: 'core-mj/meeting-collaboration',
        FileName: 'meeting-collaboration-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/meeting-collaboration-world.mjs',
        Domain: 'meetings',
        Description: 'Fixtures for persistent meeting chat, DM RLS boundaries, replies, files, and reactions.',
        ExportedSymbols: [
            'MEETING_COLLABORATION_WORLD',
            'countMeetingCollaborationWorldRecords',
            'createInMemoryMeetingChatDb',
        ],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'non-rfc4122-ids',
        UuidAuditNote: '4 RFC-4122 UUIDs; 1 mock FileStorageProvider ID 00000000-0000-0000-0000-000000000101 (line 248) is non-RFC-4122 and must be replaced before emitting to WorldManifest.',
        CountFunctionName: 'countMeetingCollaborationWorldRecords',
    },
    {
        Id: 'core-mj/mj-meet',
        FileName: 'mj-meet-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/mj-meet-world.mjs',
        Domain: 'meetings',
        Description: 'Full MJ Meet world seed with deterministic UUIDs, DB seed/cleanup functions, and CLI entrypoint.',
        ExportedSymbols: [
            'MJ_MEET_NOW',
            'mjMeetUUID',
            'buildMjMeetWorldSeed',
            'MJ_MEET_WORLD',
            'MJ_MEET_TABLES',
            'countMjMeetWorldRecords',
            'readMjMeetWorld',
            'SeedMjMeetWorld',
            'CleanupMjMeetWorld',
            'createInMemoryMjMeetDb',
        ],
        HasCliEntrypoint: true,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        UuidAuditNote: 'Generates deterministic RFC-4122 v5 UUIDs via mjMeetUUID(key).',
        SeedFunctionName: 'SeedMjMeetWorld',
        CleanupFunctionName: 'CleanupMjMeetWorld',
        CountFunctionName: 'countMjMeetWorldRecords',
    },
    {
        Id: 'core-mj/pages',
        FileName: 'pages-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/pages-world.mjs',
        Domain: 'web-studio',
        Description: 'MJ Pages world fixture with verified custom domain, redirects, BrandKit, and split tests.',
        ExportedSymbols: [
            'PAGES_WORLD',
            'BuildSummitSpec',
            'BuildSplitSpec',
            'EvalPagesFilter',
            'PAGES_WORLD_FOREIGN_KEYS',
            'CreatePagesWorldProvider',
            'CreateSqlDialectPagesProvider',
            'SeedPagesWorld',
            'PagesWorldBrandResolver',
            'CreateTreatmentAssigner',
            'CountSeededPagesWorldRecords',
        ],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'dynamic-ids',
        UuidAuditNote: 'Uses crypto.randomUUID() in in-memory helpers (lines 172, 194, 217, 289, 329, 407) and 13 zero-version placeholder UUIDs (B7000000..B7400000); replace with deterministic RFC-4122 UUIDs before emitting to WorldManifest.',
        SeedFunctionName: 'SeedPagesWorld',
        CountFunctionName: 'CountSeededPagesWorldRecords',
    },
    {
        Id: 'core-mj/public-edge',
        FileName: 'public-edge-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/public-edge-world.mjs',
        Domain: 'security',
        Description: 'Multi-tenant fixtures for Public Edge and MagicLink embed security checks.',
        ExportedSymbols: ['PUBLIC_EDGE_WORLD'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'non-rfc4122-ids',
        UuidAuditNote: '30 RFC-4122 UUIDs; references canonical SQL Server System user NEWSEQUENTIALID() ID ECAFCCEC-6A37-EF11-86D4-000D3A4E707E (version nibble E, read-only reference).',
    },
    {
        Id: 'core-mj/realtime-greeting-and-room-close',
        FileName: 'realtime-greeting-and-room-close-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/realtime-greeting-and-room-close-world.mjs',
        Domain: 'realtime',
        Description: 'Fixtures for realtime greeting audio suppression and LiveKit room-close self-termination.',
        ExportedSymbols: ['REALTIME_GREETING_CLOSE_WORLD', 'countSeededRealtimeGreetingCloseWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededRealtimeGreetingCloseWorldRecords',
    },
    {
        Id: 'core-mj/realtime-wait-for-ready',
        FileName: 'realtime-wait-for-ready-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/realtime-wait-for-ready-world.mjs',
        Domain: 'realtime',
        Description: 'Fixtures for IRealtimeSession and BaseRealtimeBridge WaitForReady integration checks.',
        ExportedSymbols: ['REALTIME_READY_WORLD', 'countSeededRealtimeReadyWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededRealtimeReadyWorldRecords',
    },
    {
        Id: 'core-mj/record-artifact',
        FileName: 'record-artifact-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/record-artifact-world.mjs',
        Domain: 'docs',
        Description: 'Multi-entity fixtures for RecordArtifact unification and delegated permissions.',
        ExportedSymbols: ['RECORD_ARTIFACT_WORLD', 'countSeededWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededWorldRecords',
    },
    {
        Id: 'core-mj/room-handoff-context',
        FileName: 'room-handoff-context-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/room-handoff-context-world.mjs',
        Domain: 'realtime',
        Description: 'Fixtures for room HandoffContext propagation, transcript array guards, and human handoff.',
        ExportedSymbols: ['ROOM_HANDOFF_CONTEXT_WORLD', 'countSeededRoomHandoffContextWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededRoomHandoffContextWorldRecords',
    },
    {
        Id: 'core-mj/room-observation-intervention',
        FileName: 'room-observation-intervention-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/room-observation-intervention-world.mjs',
        Domain: 'realtime',
        Description: 'Fixtures for room observation, intervention, and fail-closed observer authorization.',
        ExportedSymbols: ['ROOM_OBSERVATION_INTERVENTION_WORLD', 'countSeededRoomObservationWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededRoomObservationWorldRecords',
    },
    {
        Id: 'core-mj/s1-libs-component',
        FileName: 's1-libs-component-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/s1-libs-component-world.mjs',
        Domain: 'components',
        Description: 'Fixtures for Wave S1-Libs host asset base resolver and SRI integrity verification.',
        ExportedSymbols: ['S1_LIBS_WORLD', 'countSeededS1LibsWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededS1LibsWorldRecords',
    },
    {
        Id: 'core-mj/split-tests',
        FileName: 'split-tests-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/split-tests-world.mjs',
        Domain: 'web-studio',
        Description: 'Multi-entity domain world fixture for Split Tests cross-stack integration checks.',
        ExportedSymbols: ['SPLIT_TESTS_WORLD', 'countSeededSplitTestsWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'non-rfc4122-ids',
        UuidAuditNote: 'All 29 fixture IDs use zero-version placeholder UUIDs (10000000..92000000); must be replaced with deterministic RFC-4122 UUIDs before emitting to WorldManifest.',
        CountFunctionName: 'countSeededSplitTestsWorldRecords',
    },
    {
        Id: 'core-mj/visitors-engagement',
        FileName: 'visitors-engagement-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/visitors-engagement-world.mjs',
        Domain: 'web-studio',
        Description: 'Multi-organization, multi-jurisdiction fixtures for Visitor Lifecycle and engagement checks.',
        ExportedSymbols: ['VISITORS_ENGAGEMENT_WORLD', 'countSeededVisitorWorldRecords'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededVisitorWorldRecords',
    },
    {
        Id: 'core-mj/unified-inbox-v3',
        FileName: 'unified-inbox-world.mjs',
        RelativePath: 'packages/IntegrationTests/world/unified-inbox-world.mjs',
        Domain: 'inbox',
        Description: 'Deterministic multi-source fixtures for Unified Inbox v3 primitive, governance, redaction, outbox, and cross-channel driver verification.',
        ExportedSymbols: ['UNIFIED_INBOX_FIXTURE_PATH', 'UNIFIED_INBOX_WORLD', 'loadUnifiedInboxFixture', 'countSeededUnifiedInboxWorldRecords', 'buildLoomAppendItems'],
        HasCliEntrypoint: false,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        CountFunctionName: 'countSeededUnifiedInboxWorldRecords',
    },
    {
        Id: 'core-mj/web-studio-seed',
        FileName: 'web-studio-seed.mjs',
        RelativePath: 'packages/IntegrationTests/world/web-studio-seed.mjs',
        Domain: 'web-studio',
        Description: 'Synthetic two-brand Web Studio world seed (Pages, Brand Kits, Split Tests, Visitors) with CLI entrypoint.',
        ExportedSymbols: [
            'WEB_STUDIO_DEMO_DOMAIN',
            'WEB_STUDIO_SECONDARY_DEMO_DOMAIN',
            'WEB_STUDIO_APPLICATION_ID',
            'WEB_STUDIO_HUMAN_USER_AGENT',
            'WEB_STUDIO_SEED_EVENT_MARKER',
            'WEB_STUDIO_SEED_EVENT_MARKER_PROPERTY',
            'DeterministicUUID',
            'HashStringToSeed',
            'WEB_STUDIO_WORLD',
            'ListWebStudioBrands',
            'ListWebStudioDomains',
            'ListWebStudioSplitTests',
            'BuildBrandKitVersionConfiguration',
            'BuildBrandKitVersionAssetSnapshot',
            'WebStudioPageURL',
            'WEB_STUDIO_EVENT_URL_PREFIXES',
            'CountWebStudioWorldPlan',
            'BuildSummitLandingSpec',
            'BuildPageSpec',
            'BuildPageVersionPlan',
            'ComputeArmStatistics',
            'ResolveTrafficIDs',
            'BuildTraffic',
            'LegacyVisitorSubjectKey',
            'IsWebStudioSeedOwnedEvent',
            'TeamPassesBanditShares',
            'WebStudioGdprTombstoneFixture',
            'CountSplitTestOutcomes',
            'CountGoalOutcomes',
            'BuildDailyCumulativeTrajectories',
            'IsInBurnIn',
            'EvaluateGuardrails',
            'FilterEventsForReconciledAssignments',
            'ReconcileSeedAssignments',
            'IsLegacyOriginNextSeedEvent',
            'SelectStaleSeedEvents',
            'SeedWebStudioWorld',
        ],
        HasCliEntrypoint: true,
        RequiresDeterministicUuids: true,
        UuidAuditStatus: 'compliant',
        UuidAuditNote: 'Generates deterministic RFC-4122 v5 UUIDs via DeterministicUUID(name).',
        SeedFunctionName: 'SeedWebStudioWorld',
    },
];

/** Process-wide registry of IntegrationTestDriver world modules (BaseSingleton). */
export class WorldModuleRegistry extends BaseSingleton<WorldModuleRegistry> {
    private readonly modules = new Map<string, WorldModuleDescriptor>();

    protected constructor() {
        super();
        for (const descriptor of CORE_MJ_WORLD_MODULES) {
            this.modules.set(descriptor.Id, descriptor);
        }
    }

    public static get Instance(): WorldModuleRegistry {
        return super.getInstance<WorldModuleRegistry>();
    }

    /** Register a world module descriptor, throwing on conflicting duplicate IDs. */
    public Register(descriptor: WorldModuleDescriptor): void {
        const existing = this.modules.get(descriptor.Id);
        if (existing && existing.FileName !== descriptor.FileName) {
            throw new Error(
                `WorldModuleRegistry: ID '${descriptor.Id}' is already registered to '${existing.FileName}' ` +
                `(cannot re-register to '${descriptor.FileName}')`
            );
        }
        this.modules.set(descriptor.Id, descriptor);
    }

    /** Look up a registered world module by ID. */
    public Get(id: string): WorldModuleDescriptor | undefined {
        return this.modules.get(id);
    }

    /** List all registered world modules in deterministic ID order. */
    public List(): readonly WorldModuleDescriptor[] {
        return [...this.modules.values()].sort((a, b) => a.Id.localeCompare(b.Id));
    }
}

/** Pre-populated list of all registered Core MJ world modules. */
export const WORLD_MODULES: readonly WorldModuleDescriptor[] = CORE_MJ_WORLD_MODULES;

/** Register a world module descriptor on the global {@link WorldModuleRegistry}. */
export function RegisterWorldModule(descriptor: WorldModuleDescriptor): void {
    WorldModuleRegistry.Instance.Register(descriptor);
}

/** Return all registered world modules in sorted ID order. */
export function ListWorldModules(): readonly WorldModuleDescriptor[] {
    return WorldModuleRegistry.Instance.List();
}

/** Return registered world modules flagged with dynamic or non-RFC-4122 UUID audit findings. */
export function ListWorldModulesWithUuidFindings(): readonly WorldModuleDescriptor[] {
    return ListWorldModules().filter(m => m.UuidAuditStatus !== 'compliant');
}

/** Look up a single registered world module by ID. */
export function GetWorldModule(id: string): WorldModuleDescriptor | undefined {
    return WorldModuleRegistry.Instance.Get(id);
}

/**
 * Descriptor-based runner for registered Core MJ world modules with `IntegrationTestDriver`
 * `noTeardown` semantics and structured record output metadata.
 *
 * Because the 26 `packages/IntegrationTests/world/*.mjs` modules export heterogeneous data
 * fixtures and helper functions rather than a uniform runnable entrypoint, this helper is
 * **descriptor-only unless an explicit `options.Executor` is supplied**:
 * - When `options.DryRun` is `true`, returns `Status: 'Planned'`.
 * - When no `options.Executor` is provided, returns `Status: 'Skipped'` with an explanatory
 *   `ErrorMessage` (it never invokes a module implicitly or shells out).
 */
export async function RunWorldModule(
    id: string,
    options: WorldModuleRunOptions = {},
): Promise<WorldModuleRunResult> {
    const descriptor = GetWorldModule(id);
    if (!descriptor) {
        return {
            ModuleId: id,
            FileName: '',
            Status: 'Failed',
            TeardownSkipped: false,
            RecordCount: 0,
            Records: [],
            ErrorMessage: `Unknown world module '${id}'`,
        };
    }

    const noTeardown = ResolveNoTeardown(
        options.NoTeardown !== undefined ? { noTeardown: options.NoTeardown } : undefined,
    );
    const manifestLayer = options.ManifestLayer ?? DEFAULT_MANIFEST_LAYER;

    if (options.DryRun || !options.Executor) {
        return {
            ModuleId: descriptor.Id,
            FileName: descriptor.FileName,
            Status: options.DryRun ? 'Planned' : 'Skipped',
            TeardownSkipped: noTeardown.NoTeardown,
            TeardownSkippedReason: noTeardown.Reason,
            RecordCount: 0,
            Records: [],
            ...(options.DryRun
                ? {}
                : { ErrorMessage: `World module '${descriptor.Id}' is descriptor-only; supply options.Executor to execute it.` }),
        };
    }

    try {
        const outcome = await options.Executor(descriptor, {
            NoTeardown: noTeardown.NoTeardown,
            ManifestLayer: manifestLayer,
        });
        return {
            ModuleId: descriptor.Id,
            FileName: descriptor.FileName,
            Status: 'Seeded',
            TeardownSkipped: noTeardown.NoTeardown,
            TeardownSkippedReason: noTeardown.Reason,
            RecordCount: outcome.RecordCount,
            Records: outcome.Records,
        };
    } catch (error) {
        return {
            ModuleId: descriptor.Id,
            FileName: descriptor.FileName,
            Status: 'Failed',
            TeardownSkipped: noTeardown.NoTeardown,
            TeardownSkippedReason: noTeardown.Reason,
            RecordCount: 0,
            Records: [],
            ErrorMessage: error instanceof Error ? error.message : String(error),
        };
    }
}
