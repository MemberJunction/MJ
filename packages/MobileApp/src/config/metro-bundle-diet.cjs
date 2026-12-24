/**
 * @fileoverview Metro resolver bundle-diet rules for React Native / Hermes (ADR-3).
 *
 * Strips strictly server- or desktop-only transitive modules pulled through monorepo
 * workspace barrel files while preserving 100% of `@memberjunction/core-entities`
 * generated entity subclasses (`generated/entities/__mj.js`) and every engine/service
 * used by MobileApp, GraphQLDataProvider, ConversationsRuntime, and RealtimeRuntime.
 *
 * Exported as a standalone CommonJS module so unit tests can assert every rule
 * directly without booting a Metro bundler process.
 */

const fs = require('node:fs');
const path = require('node:path');

const STUBS_DIR = path.resolve(__dirname, 'metro-stubs');

const EMPTY_MODULE_STUB = path.join(STUBS_DIR, 'empty-module.cjs');
const CORE_ENTITIES_NOOP_STUB = path.join(STUBS_DIR, 'core-entities-noop.cjs');
const GOOGLE_GENAI_STUB = path.join(STUBS_DIR, 'google-genai-stub.cjs');
const DATE_FNS_STUB = path.join(STUBS_DIR, 'date-fns-stub.cjs');
const LODASH_SHIM_STUB = path.join(STUBS_DIR, 'lodash-shim.cjs');
const DATABASE_PROVIDER_BASE_STUB = path.join(STUBS_DIR, 'database-provider-base-stub.cjs');
const VIEWING_UTILITIES_STUB = path.join(STUBS_DIR, 'viewing-utilities-stub.cjs');
const AI_VECTORS_MEMORY_STUB = path.join(STUBS_DIR, 'ai-vectors-memory-stub.cjs');
const LIMITS_DIAGNOSTICS_STUB = path.join(STUBS_DIR, 'limits-diagnostics-stub.cjs');
const RUNAWAY_GOVERNANCE_STUB = path.join(STUBS_DIR, 'runaway-governance-stub.cjs');
const ACORN_STUB = path.join(STUBS_DIR, 'acorn-stub.cjs');
const REALTIME_DRIVERS_NOOP_STUB = path.join(STUBS_DIR, 'realtime-drivers-noop.cjs');
const VIEWING_CORE_UNUSED_STUB = path.join(STUBS_DIR, 'viewing-core-unused.mjs');
const SQL_SCHEMA_DDL_STUB = path.join(STUBS_DIR, 'sql-schema-ddl-stub.cjs');
const LIVEKIT_EFFECTS_STUB = path.join(STUBS_DIR, 'livekit-effects-stub.cjs');
const REALTIME_MEDIA_STUB = path.join(STUBS_DIR, 'realtime-media-stub.cjs');
const WEB_STREAMS_STUB = path.join(STUBS_DIR, 'web-streams-stub.cjs');
const HERMES_BUILTIN_SHIM = path.join(STUBS_DIR, 'hermes-builtin-shim.cjs');

/**
 * `@memberjunction/viewing-core` files the mobile Data Explorer actually executes.
 * `explorer.ts` imports `FieldFormatterCore` and `ViewerQueryPlanner`. The planner
 * pulls the filter-pill adapter and record-util. Everything else under `dist/` is
 * reached only because `dist/index.js` is `export *`, and is replaced with
 * {@link VIEWING_CORE_UNUSED_STUB}. The package specifier itself is never stubbed.
 */
const VIEWING_CORE_MOBILE_KEEP_FILES = new Set([
  'index.js',
  'filters/filter-pill.adapter.js',
  'query/viewer-query-planner.js',
  'utils/field-formatter.core.js',
  'utils/record.util.js',
]);

/**
 * Exact normalized path suffixes under `packages/MJCoreEntities/dist/` that are strictly
 * server- or desktop-only and safe to stub in the React Native Hermes bundle.
 *
 * IMPORTANT: `generated/entities/__mj.js` is NEVER in this list so every generated
 * `BaseEntity` subclass remains registered with `MJGlobal.ClassFactory`.
 */
const MJ_CORE_ENTITIES_STUB_PATTERNS = [
  // 2.71 MB minified Zod validation schemas — zero runtime usage on MobileApp.
  /\/packages\/MJCoreEntities\/dist\/generated\/schemas\/__mj\.js$/,
  // 386 KB minified Excel/formula engine — desktop/server spreadsheet artifacts only.
  /\/packages\/MJCoreEntities\/dist\/custom\/SpreadsheetEngine\.js$/,
  // Desktop document/deck/synthesis/graph engines — never invoked on MobileApp.
  /\/packages\/MJCoreEntities\/dist\/custom\/SlideDeckEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/SlideDeckPptxEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/DocumentLiveBlockEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/DocumentDesignPresets\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/ArtifactSynthesisEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/ArtifactPreviewSnapshot\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/ArtifactLockValidation\.js$/,
  // Desktop/server Office round-trip adapters (DOCX/ODF/PPTX/XLSX zip/XML manipulation).
  /\/packages\/MJCoreEntities\/dist\/custom\/office\//,
  /\/packages\/MJCoreEntities\/dist\/custom\/connectedAccountAccess\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/typedQuery\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/PromoteNoteToArtifact\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/MJThemeEntityExtended\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/approvals\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/PermissionProviders\//,
  /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/index\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/MJArtifactPermissionEntityExtended\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/MJCollectionPermissionEntityExtended\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/MJDashboardPermissionEntityExtended\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/MJAccessControlRuleEntityExtended\.js$/,
  /\/packages\/MJCoreEntities\/dist\/custom\/MessagingApps\//,
  /\/packages\/MJCoreEntities\/dist\/custom\/operations\//,
  /\/packages\/MJCoreEntities\/dist\/custom\/FormScope\//,
  /\/packages\/MJCoreEntities\/dist\/custom\/MetadataOverride\//,
  /\/packages\/MJCoreEntities\/dist\/artifact-extraction\//,
  /\/packages\/MJCoreEntities\/dist\/graph\//,
  /\/packages\/MJCoreEntities\/dist\/engines\/VideoStudioEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/CanonGraphEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/MCPEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/MessagingAppEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/BrandKitEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/knowledgeHubMetadata\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/AuditLogTypeEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/IdentityClaimEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/EncryptionEngineBase\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/SearchEngineBase\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/UserRoutineEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/interactive-forms\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/tours\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/ResourceTypeEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/GeoDataEngine\.js$/,
  /\/packages\/MJCoreEntities\/dist\/engines\/TypeTablesCache\.js$/,
  /\/packages\/MJCoreEntities\/dist\/generated\/queries\//,
  // Server-only generated remote operation classes and engine (never executed in MobileApp).
  /\/packages\/MJCoreEntities\/dist\/engines\/RemoteOperationEngineBase\.js$/,
  /\/packages\/MJCoreEntities\/dist\/generated\/remote_operations\.js$/,
];

/**
 * Other non-mobile transitive packages pulled through monorepo barrels that are
 * never executed in React Native / Hermes.
 */
const TRANSITIVE_SERVER_STUB_PATTERNS = [
  // React runtime's desktop compiler and browser script loaders
  // (interactive components execute inside sandboxed DomComponentHost WebView on mobile;
  // viewing-utilities.js is routed to VIEWING_UTILITIES_STUB so RuntimeUtilities.setupUtilities stays intact).
  /\/packages\/React\/runtime\/dist\/utilities\/library-loader\.js$/,
  /\/packages\/React\/runtime\/dist\/utilities\/library-dependency-resolver\.js$/,
  /\/packages\/React\/runtime\/dist\/utilities\/component-library-theming\.js$/,
  /\/packages\/React\/runtime\/dist\/utilities\/standard-libraries\.js$/,
  /\/packages\/React\/runtime\/dist\/utilities\/component-error-analyzer\.js$/,
  /\/packages\/React\/runtime\/dist\/compiler\/component-compiler\.js$/,
  /\/packages\/React\/runtime\/dist\/component-manager\/component-manager\.js$/,
  /\/packages\/React\/runtime\/dist\/registry\/component-registry-service\.js$/,
  /\/packages\/React\/runtime\/dist\/registry\/component-resolver\.js$/,
  /\/packages\/React\/runtime\/dist\/registry\/component-registry\.js$/,
  /\/packages\/React\/runtime\/dist\/runtime\/react-root-manager\.js$/,
  /\/packages\/React\/runtime\/dist\/runtime\/component-hierarchy\.js$/,
  // Unsupported WebSocket+PCM16 realtime voice drivers are routed to REALTIME_DRIVERS_NOOP_STUB
  // below so any transitive `Load*RealtimeClient()` guard remains callable.
  // Direct client-side realtime voice drivers, base clients, PCM audio, and test harnesses
  // (MobileApp is LiveKit-only per ADR-2; all voice providers are bridged server-side).
  /\/packages\/AI\/RealtimeClient\/dist\/generic\//,
  /\/packages\/AI\/RealtimeClient\/dist\/audio\//,
  /\/packages\/AI\/RealtimeClient\/dist\/testing\//,
  // Direct WebRTC clients unused once LiveKit server-bridged voice replaces them.
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/openAIRealtimeClient\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/openAILiveClient\.js$/,
  // Browser-only MSE/WebCodecs/DOM media decoders, capture, sampling & preview controllers are routed to
  // REALTIME_MEDIA_STUB below so RequestDisplayCapture / CapturedSurfaceOf stay safely callable.
  // Desktop/web-only LiveKitRoomCore preview, ICS scheduling, and gallery helpers (MobileApp uses
  // LiveKitRoomController, captions, topic-registry, and meet-agent-behavior directly).
  /\/packages\/LiveKitRoomCore\/dist\/livekit-preview-room-controller\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/livekit-preview-effects\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/livekit-preview\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/meeting-schedule-draft\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/meeting-embed-card\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/meeting-ics\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/meeting-dial-in\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/meeting-timestamp-format\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/meeting-whiteboard-association\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/meet-overlay-coordinator\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/gallery-tile-sorter\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/audio-meter\.js$/,
  /\/packages\/LiveKitRoomCore\/dist\/fake-livekit-room-sdk\.js$/,
  // Browser-only LiveKit WASM/Canvas processors and web React hooks (MobileApp drives LiveKit
  // through L0 LiveKitRoomController + @livekit/react-native AudioSession & VideoTrack directly).
  /\/node_modules\/@livekit\/krisp-noise-filter\//,
  /\/node_modules\/@livekit\/track-processors\//,
  /\/node_modules\/@livekit\/components-react\//,
  /\/node_modules\/@livekit\/components-core\//,
  // Unused/deprecated @livekit/react-native UI/hooks/E2EE exports (MobileApp only imports registerGlobals, AudioSession, AndroidAudioTypePresets, VideoTrack).
  // Matches both `src/` (react-native field) and `lib/module/` (ESM field) layouts.
  /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/components\/(?:BarVisualizer|LiveKitRoom|VideoView|ViewPortDetector)\.(?:js|ts|tsx)$/,
  /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/e2ee\//,
  /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/audio\/(?:MediaRecorder|AudioManagerLegacy)\.(?:js|ts|tsx)$/,
  /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/hooks(?:\.(?:js|ts|tsx)|\/)/,
  /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/use(?:Participant|Room)\.(?:js|ts|tsx)$/,
  // Server-only AI provider base classes & server realtime relay engines unused on mobile.
  /\/packages\/AI\/Core\/dist\/generic\/baseLLM\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseEmbeddings\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseImage\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseVideo\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseAudio\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseReranker\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseDecision\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseSystemOneDecision\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseRealtime\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseRealtimeChannelServer\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeProxyRegistry\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeSessionResumption\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeConversationMemory\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeVideoOutput\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/fmp4Reader\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/errorAnalyzer\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/openAICompatibleTools\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/thinkingStreamExtractor\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/apiKeyDictionary\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/modelCostTiers\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/baseDiffusion\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeToolBatchBarrier\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeTurnDetection\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeUsage\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeVideoFrames\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeVisionNotes\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeConnectionSetup\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/realtimeDroppedInputReporter\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/toolTurnEncoding\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/transcriptContinuation\.js$/,
  /\/packages\/AI\/Core\/dist\/generic\/turnDetectionSettings\.js$/,
  // Server-only realtime cost/usage calculation helpers unused on mobile.
  /\/packages\/AI\/BaseAIEngine\/dist\/RealtimeCostLines\.js$/,
  /\/packages\/AI\/BaseAIEngine\/dist\/RealtimeUsageRecord\.js$/,
  // Server-side AI agent governance/workflow/policy engines & vector/actions deps unused on mobile.
  /\/packages\/AI\/CorePlus\/dist\/realtime-channel-scope\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/realtime-channel-exposure\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/realtime-session-policy\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/realtime-recording-shard-format\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/safe-persist\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/prompt\.system-placeholders\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/AgentUserPolicyEngine\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/AgentUserPolicyChannelResolver\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/AgentUserPolicySettingsSchema\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/TypedActionPolicyGuard\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/human-task-provider\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/agent-configuration\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/agent-configuration-narrowing\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/conversation-routing-decision\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/doc-citation-bridge\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/FieldSuggestionAutoApplyPolicy\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/realtime-cards\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/workflow-budget\.js$/,
  /\/packages\/AI\/CorePlus\/dist\/egress-governance\//,
  /\/packages\/AI\/CorePlus\/dist\/task-graph\//,
  /\/packages\/AI\/Vectors\//,
  /\/packages\/Actions\/Base\/dist\//,
  // Server-only RunQuery SQL template filter implementations inside MJCore
  // (compositeFilterSQL.js and fieldSecuritySQLGate.js MUST remain intact for GraphQLDataProvider & FLS).
  /\/packages\/MJCore\/dist\/generic\/runQuerySQLFilterImplementations\.js$/,
  // Server-only PostgreSQL SQL-rewriting and index-catalog helpers inside SQLDialect.
  /\/packages\/SQLDialect\/dist\/postgresqlAutoQuote\.js$/,
  /\/packages\/SQLDialect\/dist\/postgresqlRestarLayeredOuter\.js$/,
  /\/packages\/SQLDialect\/dist\/indexCatalog\.js$/,
  // Desktop dashboard layout editor/preview helpers (MobileApp renders dashboards read-only).
  /\/packages\/UI\/dashboards-core\/dist\/dashboard-layout-editor\.js$/,
  /\/packages\/UI\/dashboards-core\/dist\/dashboard-layout-preview\.js$/,
  /\/packages\/UI\/dashboards-core\/dist\/part-inputs-editor\.js$/,
  // Authoring/scaffold form helpers unused by MobileApp runtime.
  /\/packages\/InteractiveComponents\/dist\/forms\//,
];

const REALTIME_DRIVER_NOOP_PATTERNS = [
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/geminiRealtimeClient\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/geminiEnterpriseRealtimeClient\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/geminiDuplexClient\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/geminiAvatarOutput\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/geminiVideoInput\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/assemblyAIRealtimeClient\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/assemblyAIVoiceRealtimeClient\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/elevenLabsRealtimeClient\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/elevenRealtimeClient\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/xaiRealtimeClient\.js$/,
  /\/packages\/AI\/RealtimeClient\/dist\/drivers\/huggingFaceRealtimeClient\.js$/,
];

function toPosix(filePath) {
  return typeof filePath === 'string' ? filePath.split(path.sep).join('/') : '';
}

/**
 * Forces `rxjs` and `rxjs/operators` onto one build.
 *
 * Package exports send the bare specifier to `dist/esm5` and, under Metro's
 * `require` condition, send `rxjs/operators` to `dist/cjs`. Both graphs were
 * landing in the Hermes bundle (duplicate Observable / Subscriber / operators).
 * The esm5 index already re-exports `buffer`, `debounceTime`, `filter`, and `map`,
 * which are the only `rxjs/operators` symbols imported by kept runtime modules
 * (`baseEngine.js`, `cards-state-engine.js`). Paths that already point inside
 * `dist/` are left alone so this cannot recurse.
 *
 * @param {string} moduleName Raw import specifier.
 * @returns {string | null} Replacement specifier, or `null` when not an rxjs entry.
 */
function CanonicalizeRxjsSpecifier(moduleName) {
  if (moduleName === 'rxjs' || moduleName === 'rxjs/operators') {
    return 'rxjs/dist/esm5/index.js';
  }
  return null;
}

let rxjsEsm5IndexPath;
let canonicalBufferPath;
let canonicalExpoStreamsPath;

/**
 * Resolves MobileApp's own `expo/virtual/streams.js` so sibling workspace copies
 * (e.g. `expo@54.0.35` vs `expo@54.0.37`) do not ship duplicate 65 KB stream shims.
 *
 * @returns {string | null}
 */
function ResolveCanonicalExpoStreamsPath() {
  if (canonicalExpoStreamsPath) {
    return canonicalExpoStreamsPath;
  }
  const mobileRoot = path.resolve(__dirname, '../..');
  try {
    const candidate = path.join(mobileRoot, 'node_modules', 'expo', 'virtual', 'streams.js');
    if (fs.existsSync(candidate)) {
      canonicalExpoStreamsPath = fs.realpathSync(candidate);
      return canonicalExpoStreamsPath;
    }
  } catch {
    // Fallback below.
  }
  try {
    canonicalExpoStreamsPath = require.resolve('expo/virtual/streams.js', { paths: [mobileRoot] });
    return canonicalExpoStreamsPath;
  } catch {
    return null;
  }
}

/**
 * Resolves a single `buffer` build so nested deps (`buffer@5.7.1` vs `buffer@6.0.3`)
 * do not ship duplicate Buffer polyfills in the Hermes bundle.
 *
 * @returns {string | null}
 */
function ResolveCanonicalBufferPath() {
  if (canonicalBufferPath) {
    return canonicalBufferPath;
  }
  const workspaceRoot = path.resolve(__dirname, '../../../..');
  const candidates = [];
  const pnpmDir = path.join(workspaceRoot, 'node_modules', '.pnpm');
  if (fs.existsSync(pnpmDir)) {
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (entry.startsWith('buffer@6.')) {
        const indexPath = path.join(pnpmDir, entry, 'node_modules', 'buffer', 'index.js');
        if (fs.existsSync(indexPath)) {
          candidates.push(indexPath);
        }
      }
    }
  }
  if (candidates.length > 0) {
    candidates.sort();
    canonicalBufferPath = candidates[candidates.length - 1];
    return canonicalBufferPath;
  }
  try {
    canonicalBufferPath = require.resolve('buffer/index.js', { paths: [workspaceRoot] });
    return canonicalBufferPath;
  } catch {
    return null;
  }
}

/**
 * Absolute path of the single rxjs build the diet keeps.
 * Resolving `rxjs/dist/esm5/index.js` as a package subpath warns, because that
 * file is not an `exports` entry. The package root's `package.json` is, and the
 * esm5 index sits next to it on disk.
 *
 * @returns {string | null}
 */
function ResolveRxjsEsm5IndexPath() {
  if (rxjsEsm5IndexPath) {
    return rxjsEsm5IndexPath;
  }
  const lookupRoots = [
    // rxjs is not hoisted to the workspace root. MJCore depends on it, so its
    // node_modules link is a stable place to resolve the real package.
    path.resolve(__dirname, '../../../MJCore'),
    path.resolve(__dirname, '../../../MJGlobal'),
    path.resolve(__dirname, '../../../..'),
  ];
  for (const root of lookupRoots) {
    try {
      const pkgJson = require.resolve('rxjs/package.json', { paths: [root] });
      const candidate = path.join(path.dirname(pkgJson), 'dist/esm5/index.js');
      if (fs.existsSync(candidate)) {
        rxjsEsm5IndexPath = candidate;
        return rxjsEsm5IndexPath;
      }
    } catch {
      // Try the next root.
    }
  }
  return null;
}

/**
 * @param {string} normalized Posix absolute path.
 * @returns {boolean} True when the file is an unused viewing-core dist module.
 */
function IsUnusedViewingCoreDistFile(normalized) {
  const match = normalized.match(/\/packages\/UI\/viewing-core\/dist\/(.+\.js)$/);
  if (!match) {
    return false;
  }
  return !VIEWING_CORE_MOBILE_KEEP_FILES.has(match[1]);
}

/**
 * Given a requested module specifier and its resolved absolute path (if available),
 * returns an override stub file path or `null` to keep normal Metro resolution.
 *
 * @param {string} moduleName Raw import specifier.
 * @param {string | null | undefined} resolvedFilePath Normal Metro resolved file path.
 * @returns {string | null} Stub file path or `null`.
 */
function ResolveMobileBundleDietStub(moduleName, resolvedFilePath) {
  if (moduleName === '@google/genai' || moduleName.startsWith('@google/genai/')) {
    return GOOGLE_GENAI_STUB;
  }
  if (
    moduleName === '@livekit/krisp-noise-filter' ||
    moduleName.startsWith('@livekit/krisp-noise-filter/') ||
    moduleName === '@livekit/track-processors' ||
    moduleName.startsWith('@livekit/track-processors/') ||
    moduleName === '@livekit/components-react' ||
    moduleName.startsWith('@livekit/components-react/') ||
    moduleName === '@livekit/components-core' ||
    moduleName.startsWith('@livekit/components-core/')
  ) {
    return EMPTY_MODULE_STUB;
  }
  if (moduleName === 'date-fns' || moduleName.startsWith('date-fns/')) {
    return DATE_FNS_STUB;
  }
  if (moduleName === 'lodash') {
    return LODASH_SHIM_STUB;
  }
  if (moduleName === 'acorn' || moduleName.startsWith('acorn/')) {
    return ACORN_STUB;
  }
  if (moduleName === '@memberjunction/ai-vectors-memory' || moduleName.startsWith('@memberjunction/ai-vectors-memory/')) {
    return AI_VECTORS_MEMORY_STUB;
  }
  if (moduleName === '@memberjunction/actions-base' || moduleName.startsWith('@memberjunction/actions-base/')) {
    return EMPTY_MODULE_STUB;
  }
  if (moduleName === '@memberjunction/tours-runtime' || moduleName.startsWith('@memberjunction/tours-runtime/')) {
    return EMPTY_MODULE_STUB;
  }
  if (moduleName === 'web-streams-polyfill' || moduleName.startsWith('web-streams-polyfill/')) {
    return WEB_STREAMS_STUB;
  }
  if (
    moduleName === 'promise.allsettled' ||
    moduleName.startsWith('promise.allsettled/') ||
    moduleName === 'array.prototype.at' ||
    moduleName.startsWith('array.prototype.at/')
  ) {
    return HERMES_BUILTIN_SHIM;
  }

  const normalized = toPosix(resolvedFilePath);
  if (!normalized) {
    return null;
  }

  if (/\/packages\/MJCore\/dist\/generic\/databaseProviderBase\.js$/.test(normalized)) {
    return DATABASE_PROVIDER_BASE_STUB;
  }
  if (/\/packages\/React\/runtime\/dist\/utilities\/viewing-utilities\.js$/.test(normalized)) {
    return VIEWING_UTILITIES_STUB;
  }
  if (/\/packages\/AI\/Vectors\/Memory\/dist\//.test(normalized)) {
    return AI_VECTORS_MEMORY_STUB;
  }
  if (/\/packages\/AI\/CorePlus\/dist\/limits-diagnostics\.js$/.test(normalized)) {
    return LIMITS_DIAGNOSTICS_STUB;
  }
  if (/\/packages\/AI\/CorePlus\/dist\/runaway-governance\.js$/.test(normalized)) {
    return RUNAWAY_GOVERNANCE_STUB;
  }
  if (IsUnusedViewingCoreDistFile(normalized)) {
    return VIEWING_CORE_UNUSED_STUB;
  }
  if (/\/node_modules\/acorn\//.test(normalized)) {
    return ACORN_STUB;
  }
  if (/\/packages\/SQLDialect\/dist\/dialects\/(?:base|sqlServer|postgresql)SchemaDDL\.js$/.test(normalized)) {
    return SQL_SCHEMA_DDL_STUB;
  }
  if (/\/packages\/LiveKitRoomCore\/dist\/livekit-effects\.js$/.test(normalized)) {
    return LIVEKIT_EFFECTS_STUB;
  }
  if (/\/packages\/AI\/RealtimeClient\/dist\/media\//.test(normalized)) {
    return REALTIME_MEDIA_STUB;
  }
  if (/\/node_modules\/expo\/virtual\/streams\.js$/.test(normalized)) {
    const canonical = ResolveCanonicalExpoStreamsPath();
    if (canonical && toPosix(canonical) !== normalized) {
      return canonical;
    }
  }
  if (/\/node_modules\/\.pnpm\/buffer@5\./.test(normalized) && /\/buffer\/index\.js$/.test(normalized)) {
    const canonical = ResolveCanonicalBufferPath();
    if (canonical) {
      return canonical;
    }
  }

  for (const pattern of MJ_CORE_ENTITIES_STUB_PATTERNS) {
    if (pattern.test(normalized)) {
      return CORE_ENTITIES_NOOP_STUB;
    }
  }

  for (const pattern of REALTIME_DRIVER_NOOP_PATTERNS) {
    if (pattern.test(normalized)) {
      return REALTIME_DRIVERS_NOOP_STUB;
    }
  }

  for (const pattern of TRANSITIVE_SERVER_STUB_PATTERNS) {
    if (pattern.test(normalized)) {
      return EMPTY_MODULE_STUB;
    }
  }

  return null;
}

/**
 * Creates a Metro `resolver.resolveRequest` function that applies ADR-3 bundle-diet
 * stubs cleanly on top of Metro's default resolver.
 */
function CreateMobileBundleDietResolver() {
  return (context, moduleName, platform) => {
    const directStub = ResolveMobileBundleDietStub(moduleName, null);
    if (directStub) {
      return { type: 'sourceFile', filePath: directStub };
    }

    if (CanonicalizeRxjsSpecifier(moduleName)) {
      const rxjsIndex = ResolveRxjsEsm5IndexPath();
      if (rxjsIndex) {
        return { type: 'sourceFile', filePath: rxjsIndex };
      }
    }

    if (moduleName === 'buffer' || moduleName === 'buffer/') {
      const bufferPath = ResolveCanonicalBufferPath();
      if (bufferPath) {
        return { type: 'sourceFile', filePath: bufferPath };
      }
    }

    const resolution = context.resolveRequest(context, moduleName, platform);
    if (resolution && resolution.type === 'sourceFile' && resolution.filePath) {
      const resolvedStub = ResolveMobileBundleDietStub(moduleName, resolution.filePath);
      if (resolvedStub) {
        return { type: 'sourceFile', filePath: resolvedStub };
      }
    }
    return resolution;
  };
}

module.exports = {
  EMPTY_MODULE_STUB,
  CORE_ENTITIES_NOOP_STUB,
  GOOGLE_GENAI_STUB,
  DATE_FNS_STUB,
  LODASH_SHIM_STUB,
  DATABASE_PROVIDER_BASE_STUB,
  VIEWING_UTILITIES_STUB,
  AI_VECTORS_MEMORY_STUB,
  LIMITS_DIAGNOSTICS_STUB,
  RUNAWAY_GOVERNANCE_STUB,
  ACORN_STUB,
  REALTIME_DRIVERS_NOOP_STUB,
  VIEWING_CORE_UNUSED_STUB,
  SQL_SCHEMA_DDL_STUB,
  LIVEKIT_EFFECTS_STUB,
  REALTIME_MEDIA_STUB,
  WEB_STREAMS_STUB,
  HERMES_BUILTIN_SHIM,
  VIEWING_CORE_MOBILE_KEEP_FILES,
  MJ_CORE_ENTITIES_STUB_PATTERNS,
  REALTIME_DRIVER_NOOP_PATTERNS,
  TRANSITIVE_SERVER_STUB_PATTERNS,
  CanonicalizeRxjsSpecifier,
  ResolveRxjsEsm5IndexPath,
  ResolveMobileBundleDietStub,
  CreateMobileBundleDietResolver,
};
