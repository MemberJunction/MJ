/**
 * @fileoverview Metro resolver bundle-diet rules for React Native / Hermes (ADR-3).
 *
 * Declares a self-documented manifest (`STUB_MANIFEST`) of strictly server- or
 * desktop-only transitive modules stripped from monorepo workspace barrel files
 * while preserving 100% of `@memberjunction/core-entities` generated entity
 * subclasses (`generated/entities/__mj.js`) and every engine/service used by
 * MobileApp, GraphQLDataProvider, ConversationsRuntime, and RealtimeRuntime.
 *
 * Exported as a standalone CommonJS module so unit tests can assert every rule,
 * stub file, and forbidden server dependency directly without booting Metro.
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
const ARTIFACTS_CORE_STUB = path.join(STUBS_DIR, 'artifacts-core-stub.cjs');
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
 * `@memberjunction/viewing-core` files the mobile Data Explorer & Views surface actually executes:
 * - `ViewerQueryPlanner` + `ResolveViewTypeRequiredFields` (`MJ#8653` narrow-field projection)
 * - `ChartSeriesEngine` (bar, line, area, pie/donut, scatter, dual-axis combo chart aggregation)
 * - `FindViewTypeConfigEntry` / `NormalizeBuiltInViewTypeName` (`view-config-schemas.js`)
 * - `FieldFormatterCore`, `EntitySchemaAdapter`, `sql-type-mapping.util`, `smart-view-defaults`
 * Everything else under `dist/` (Pivot, Kanban, Gantt, Calendar, Cluster, Spatial, Grid editing,
 * Interoperability) is reached only via `dist/index.js` `export *` and collapses to
 * {@link VIEWING_CORE_UNUSED_STUB}. The package specifier itself is never stubbed.
 */
const VIEWING_CORE_MOBILE_KEEP_FILES = new Set([
  'index.js',
  'filters/filter-pill.adapter.js',
  'projections/chart-series.engine.js',
  'query/view-type-required-fields.util.js',
  'query/viewer-query-planner.js',
  'schema/entity-schema.adapter.js',
  'schema/sql-type-mapping.util.js',
  'types/view-config-schemas.js',
  'utils/field-formatter.core.js',
  'utils/record.util.js',
  'utils/smart-view-defaults.js',
]);

/**
 * `@memberjunction/display-core` pure-L0 helper files transitively executed by the kept
 * `@memberjunction/viewing-core` modules on mobile (`ChartSeriesEngine`,
 * `ResolveViewTypeRequiredFields`, `FindViewTypeConfigEntry`, `FieldFormatterEngine`,
 * `SafeCssColor`, `CollectDisplayConfigRequiredFields`, `NormalizeBuiltInViewTypeName`).
 * Everything else under `dist/` (desktop Gantt/Kanban/Pivot/Graph/Hierarchy/Cluster/Spatial/
 * DOM-keyboard-map engines pulling `@memberjunction/diagram-core`, `d3`, `ag-grid-community`,
 * etc.) is reached only via `dist/index.js` `export *` and collapses to
 * {@link VIEWING_CORE_UNUSED_STUB} to protect the Hermes bundle budget (ADR-3).
 */
const DISPLAY_CORE_MOBILE_KEEP_FILES = new Set([
  'index.js',
  'engines/chart-series.engine.js',
  'engines/master-detail.engine.js',
  'events/index.js',
  'types/dataset-schema.js',
  'types/display-config.js',
  'types/view-type-config-schemas.js',
  'utils/date-utils.js',
  'utils/field-formatter.engine.js',
  'utils/field-name-tokens.util.js',
  'utils/id-compare.util.js',
  'utils/smart-display-defaults.js',
]);

/**
 * `@memberjunction/inbox-core` files MobileApp executes (`InboxUserSettings` parsing/serialization
 * and meeting-invite normalization). Everything else under `dist/` (desktop spreadsheet/PDF/HTML
 * preview engines pulling `xlsx`, `pdfjs-dist`, `record-preview-core`, `diagram-core`,
 * `display-core`) is reached only via `dist/index.js` `export *` and is replaced with an empty
 * ESM stub to protect the Hermes `< 15 MB` bundle budget (ADR-3).
 */
const INBOX_CORE_MOBILE_KEEP_FILES = new Set([
  'index.js',
  'calendar-entry.js',
  'types/inbox-models.js',
  'engines/meeting-invite.engine.js',
]);

/**
 * Server-only npm packages that must never enter MobileApp's direct or transitive
 * non-stubbed runtime dependency graph. Verified by `src/__tests__/bundle-diet.test.ts`.
 */
const FORBIDDEN_SERVER_PACKAGES = Object.freeze([
  'mssql',
  'tedious',
  'pg',
  'pg-native',
  'mysql',
  'mysql2',
  'sqlite3',
  'better-sqlite3',
  'typeorm',
  'express',
  'fastify',
  'koa',
  'playwright',
  'playwright-core',
  'puppeteer',
  'puppeteer-core',
  '@apollo/server',
  'type-graphql',
  'flyway',
  'dockerode',
  'node-pty',
  'sharp',
]);

function toPosix(filePath) {
  return typeof filePath === 'string' ? filePath.split(path.sep).join('/') : '';
}

/**
 * @param {string} normalized Posix absolute path.
 * @returns {boolean} True when the file is an unused viewing-core dist module.
 */
function IsUnusedViewingCoreDistFile(normalized) {
  const match = normalized.match(/\/(?:packages\/UI\/viewing-core|@memberjunction\/viewing-core)\/dist\/(.+\.js)$/);
  if (!match) {
    return false;
  }
  return !VIEWING_CORE_MOBILE_KEEP_FILES.has(match[1]);
}

/**
 * @param {string} normalized Posix absolute path.
 * @returns {boolean} True when the file is an unused desktop-only display-core dist module.
 */
function IsUnusedDisplayCoreDistFile(normalized) {
  const match = normalized.match(/\/(?:packages\/UI\/display-core|@memberjunction\/display-core)\/dist\/(.+\.js)$/);
  if (!match) {
    return false;
  }
  return !DISPLAY_CORE_MOBILE_KEEP_FILES.has(match[1]);
}

/**
 * @param {string} normalized Posix absolute path.
 * @returns {boolean} True when the file is an unused desktop-only inbox-core dist module.
 */
function IsUnusedInboxCoreDistFile(normalized) {
  const match = normalized.match(/\/(?:packages\/UI\/inbox-core|@memberjunction\/inbox-core)\/dist\/(.+\.js)$/);
  if (!match) {
    return false;
  }
  return !INBOX_CORE_MOBILE_KEEP_FILES.has(match[1]);
}

function createManifestEntry(entry) {
  return Object.freeze({
    ...entry,
    stubPath: path.join(STUBS_DIR, entry.stubFile),
    specifiers: entry.specifiers ? Object.freeze([...entry.specifiers]) : undefined,
    exactSpecifiers: entry.exactSpecifiers ? Object.freeze([...entry.exactSpecifiers]) : undefined,
    patterns: entry.patterns ? Object.freeze([...entry.patterns]) : undefined,
  });
}

/**
 * Declarative manifest of every Metro bundle-diet stub active in MobileApp.
 *
 * Evaluation order:
 *   1. All `matchKind: 'specifier'` entries run against the raw import specifier.
 *   2. All `matchKind: 'path'` and `matchKind: 'custom'` entries run in array order
 *      against the posix-normalized resolved file path.
 *
 * Each entry documents its owning package, category, and rationale so reviewers
 * can audit why a module is stubbed and remove stale entries safely.
 */
const STUB_MANIFEST = Object.freeze([
  // --- Specifier-level overrides (short-circuit before Metro file resolution) ---
  createManifestEntry({
    id: 'google-genai-sdk',
    stubFile: 'google-genai-stub.cjs',
    ownerPackage: '@google/genai',
    category: 'unsupported-transport',
    matchKind: 'specifier',
    specifiers: ['@google/genai'],
    rationale:
      'MobileApp declines direct WebSocket/PCM16 voice providers including Gemini Live; avoids bundling ~1 MB SDK into Hermes.',
  }),
  createManifestEntry({
    id: 'date-fns-fallback',
    stubFile: 'date-fns-stub.cjs',
    ownerPackage: 'date-fns',
    category: 'bundle-size-shim',
    matchKind: 'specifier',
    specifiers: ['date-fns'],
    rationale:
      'Pulled only through server-side prompt placeholder modules excluded from Hermes; provides minimal ISO string format fallback.',
  }),
  createManifestEntry({
    id: 'lodash-minimal-shim',
    stubFile: 'lodash-shim.cjs',
    ownerPackage: 'lodash',
    category: 'bundle-size-shim',
    matchKind: 'specifier',
    exactSpecifiers: ['lodash'],
    rationale:
      'Replaces the ~520 KB lodash monolith with the 5 helpers @memberjunction/global relies on (isObject, isArray, isPlainObject, omit, groupBy).',
  }),
  createManifestEntry({
    id: 'acorn-specifier',
    stubFile: 'acorn-stub.cjs',
    ownerPackage: 'acorn',
    category: 'bundle-size-shim',
    matchKind: 'specifier',
    specifiers: ['acorn'],
    rationale:
      'SafeExpressionEvaluator imports acorn.parse; exports a callable error stub to keep the JS parser out of Hermes.',
  }),
  createManifestEntry({
    id: 'ai-vectors-memory-specifier',
    stubFile: 'ai-vectors-memory-stub.cjs',
    ownerPackage: '@memberjunction/ai-vectors-memory',
    category: 'server-only',
    matchKind: 'specifier',
    specifiers: ['@memberjunction/ai-vectors-memory'],
    rationale:
      'RuntimeUtilities constructs SimpleVectorService though ai.VectorService is not proxied on mobile; inert class avoids vector kernels in Hermes.',
  }),
  createManifestEntry({
    id: 'actions-base-specifier',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/actions-base',
    category: 'server-only',
    matchKind: 'specifier',
    specifiers: ['@memberjunction/actions-base'],
    rationale:
      'Action execution runs server-side behind MJAPI; mobile never executes @memberjunction/actions-base directly.',
  }),
  createManifestEntry({
    id: 'artifacts-core-specifier',
    stubFile: 'artifacts-core-stub.cjs',
    ownerPackage: '@memberjunction/artifacts-core',
    category: 'desktop-only',
    matchKind: 'specifier',
    specifiers: ['@memberjunction/artifacts-core'],
    rationale:
      'Desktop/server headless artifact engines (sheets, slides, PPTX, docs, office) are unused on Hermes.',
  }),
  createManifestEntry({
    id: 'tours-runtime-specifier',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/tours-runtime',
    category: 'desktop-only',
    matchKind: 'specifier',
    specifiers: ['@memberjunction/tours-runtime'],
    rationale:
      'Guided tours are an Explorer desktop overlay with no mobile runtime surface.',
  }),
  createManifestEntry({
    id: 'livekit-web-processors-specifier',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@livekit/krisp-noise-filter',
    category: 'desktop-only',
    matchKind: 'specifier',
    specifiers: [
      '@livekit/krisp-noise-filter',
      '@livekit/track-processors',
      '@livekit/components-react',
      '@livekit/components-core',
    ],
    rationale:
      'Browser-only LiveKit WASM/Canvas processors and web React hooks; MobileApp drives LiveKit via L0 LiveKitRoomController and @livekit/react-native.',
  }),
  createManifestEntry({
    id: 'web-streams-polyfill-specifier',
    stubFile: 'web-streams-stub.cjs',
    ownerPackage: 'web-streams-polyfill',
    category: 'bundle-size-shim',
    matchKind: 'specifier',
    specifiers: ['web-streams-polyfill'],
    rationale:
      'Replaces the heavy web-streams-polyfill bundle with a lightweight Hermes-compatible streams stub.',
  }),
  createManifestEntry({
    id: 'hermes-builtin-shims-specifier',
    stubFile: 'hermes-builtin-shim.cjs',
    ownerPackage: 'promise.allsettled',
    category: 'bundle-size-shim',
    matchKind: 'specifier',
    specifiers: ['promise.allsettled', 'array.prototype.at'],
    rationale:
      'Hermes natively provides Promise.allSettled and Array.prototype.at; avoids bundling es-abstract polyfill chains.',
  }),

  // --- Path-level overrides (evaluated in order against resolved absolute paths) ---
  createManifestEntry({
    id: 'mjcore-database-provider-base',
    stubFile: 'database-provider-base-stub.cjs',
    ownerPackage: '@memberjunction/core',
    category: 'server-only',
    matchKind: 'path',
    patterns: [/\/packages\/MJCore\/dist\/generic\/databaseProviderBase\.js$/],
    rationale:
      'MobileApp always uses GraphQLDataProvider; baseEntity/baseEngine only need DatabaseProviderBase for instanceof checks.',
  }),
  createManifestEntry({
    id: 'react-runtime-viewing-utilities',
    stubFile: 'viewing-utilities-stub.cjs',
    ownerPackage: '@memberjunction/react-runtime',
    category: 'desktop-only',
    matchKind: 'path',
    patterns: [/\/packages\/React\/runtime\/dist\/utilities\/viewing-utilities\.js$/],
    rationale:
      'RuntimeUtilities.setupUtilities calls CreateInRealmViewingTransport/CreateViewingUtilities; inert objects keep the WebView bridge intact without full viewing-core.',
  }),
  createManifestEntry({
    id: 'ai-vectors-memory-dist',
    stubFile: 'ai-vectors-memory-stub.cjs',
    ownerPackage: '@memberjunction/ai-vectors-memory',
    category: 'server-only',
    matchKind: 'path',
    patterns: [/\/packages\/AI\/Vectors\/Memory\/dist\//],
    rationale:
      'Matches direct relative/workspace paths into AI/Vectors/Memory dist when not intercepted by package specifier.',
  }),
  createManifestEntry({
    id: 'ai-core-plus-limits-diagnostics',
    stubFile: 'limits-diagnostics-stub.cjs',
    ownerPackage: '@memberjunction/ai-core-plus',
    category: 'server-only',
    matchKind: 'path',
    patterns: [/\/packages\/AI\/CorePlus\/dist\/limits-diagnostics\.js$/],
    rationale:
      'MJAIAgentRunEntityExtended imports these helpers; pass-through stubs keep getter/setter safe without server limits resolution logic.',
  }),
  createManifestEntry({
    id: 'ai-core-plus-runaway-governance',
    stubFile: 'runaway-governance-stub.cjs',
    ownerPackage: '@memberjunction/ai-core-plus',
    category: 'server-only',
    matchKind: 'path',
    patterns: [/\/packages\/AI\/CorePlus\/dist\/runaway-governance\.js$/],
    rationale:
      'MJAIAgentRunEntityExtended imports checkpoint helpers; pass-through stubs keep getter/setter safe without server governance logic.',
  }),
  createManifestEntry({
    id: 'viewing-core-unused-exports',
    stubFile: 'viewing-core-unused.mjs',
    ownerPackage: '@memberjunction/viewing-core',
    category: 'bundle-size-shim',
    matchKind: 'custom',
    predicate: IsUnusedViewingCoreDistFile,
    rationale:
      'Keeps only the planner, narrow-field projection, ChartSeriesEngine, and formatter files mobile Data Explorer & Views execute while collapsing unused `export *` barrel targets to empty ESM.',
  }),
  createManifestEntry({
    id: 'display-core-unused-desktop-exports',
    stubFile: 'viewing-core-unused.mjs',
    ownerPackage: '@memberjunction/display-core',
    category: 'bundle-size-shim',
    matchKind: 'custom',
    predicate: IsUnusedDisplayCoreDistFile,
    rationale:
      'Keeps only the pure-L0 display-core chart, config, master-detail field collector, date, and formatter helpers transitively imported by kept viewing-core files while collapsing unused desktop projection/diagram engines (Gantt, Kanban, Pivot, Graph, Hierarchy, Spatial, DOM) to empty ESM.',
  }),
  createManifestEntry({
    id: 'inbox-core-unused-desktop-exports',
    stubFile: 'viewing-core-unused.mjs',
    ownerPackage: '@memberjunction/inbox-core',
    category: 'bundle-size-shim',
    matchKind: 'custom',
    predicate: IsUnusedInboxCoreDistFile,
    rationale:
      'Keeps inbox-models (InboxUserSettings) and meeting-invite engines while collapsing desktop preview engines (xlsx/pdfjs-dist/diagram-core/display-core) reached via `export *` to empty ESM.',
  }),
  createManifestEntry({
    id: 'acorn-node-modules',
    stubFile: 'acorn-stub.cjs',
    ownerPackage: 'acorn',
    category: 'bundle-size-shim',
    matchKind: 'path',
    patterns: [/\/node_modules\/acorn\//],
    rationale:
      'Catches resolved node_modules/acorn paths when imported via relative or hoisted locations.',
  }),
  createManifestEntry({
    id: 'sql-dialect-schema-ddl',
    stubFile: 'sql-schema-ddl-stub.cjs',
    ownerPackage: '@memberjunction/sql-dialect',
    category: 'server-only',
    matchKind: 'path',
    patterns: [/\/packages\/SQLDialect\/dist\/dialects\/(?:base|sqlServer|postgresql)SchemaDDL\.js$/],
    rationale:
      'Database DDL generation is server-only; provides lightweight BaseSchemaDDL/SQLServerSchemaDDL/PostgreSQLSchemaDDL class stubs.',
  }),
  createManifestEntry({
    id: 'livekit-effects',
    stubFile: 'livekit-effects-stub.cjs',
    ownerPackage: '@memberjunction/livekit-room-core',
    category: 'desktop-only',
    matchKind: 'path',
    patterns: [/\/packages\/LiveKitRoomCore\/dist\/livekit-effects\.js$/],
    rationale:
      'Browser-only Krisp/background video effect processors; stub returns safe no-op fallback results on React Native.',
  }),
  createManifestEntry({
    id: 'realtime-client-media',
    stubFile: 'realtime-media-stub.cjs',
    ownerPackage: '@memberjunction/ai-realtime-client',
    category: 'desktop-only',
    matchKind: 'path',
    patterns: [/\/packages\/AI\/RealtimeClient\/dist\/media\//],
    rationale:
      'Browser-only MSE/WebCodecs/DOM media capture & preview controllers; stub keeps GetDisplayCaptureSupport/RequestDisplayCapture/CapturedSurfaceOf safely callable.',
  }),
  createManifestEntry({
    id: 'core-entities-server-and-desktop',
    stubFile: 'core-entities-noop.cjs',
    ownerPackage: '@memberjunction/core-entities',
    category: 'desktop-only',
    matchKind: 'path',
    group: 'mj-core-entities',
    patterns: [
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
      /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/index\.js$/,
      /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/MJArtifactPermissionEntityExtended\.js$/,
      /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/MJCollectionPermissionEntityExtended\.js$/,
      /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/MJDashboardPermissionEntityExtended\.js$/,
      /\/packages\/MJCoreEntities\/dist\/custom\/Permissions\/MJAccessControlRuleEntityExtended\.js$/,
      /\/packages\/MJCoreEntities\/dist\/custom\/PermissionProviders\//,
      /\/packages\/MJCoreEntities\/dist\/custom\/MessagingApps\//,
      /\/packages\/MJCoreEntities\/dist\/custom\/operations\//,
      /\/packages\/MJCoreEntities\/dist\/custom\/FormScope\//,
      /\/packages\/MJCoreEntities\/dist\/custom\/MetadataOverride\//,
      /\/packages\/MJCoreEntities\/dist\/artifact-extraction\//,
      // Keep graph/index.js, BaseGraphEdgeProvider.js, and policies/AIAccessHelpers.js unstubbed so
      // ComputeDirectAIAgentPermissions and ComputeDirectAISkillPermissions execute cleanly at runtime.
      /\/packages\/MJCoreEntities\/dist\/graph\/(?!(?:index\.js|BaseGraphEdgeProvider\.js|policies\/AIAccessHelpers\.js)$)/,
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
      /\/packages\/MJCoreEntities\/dist\/engines\/projects\.js$/,
      /\/packages\/MJCoreEntities\/dist\/engines\/tours\.js$/,
      /\/packages\/MJCoreEntities\/dist\/engines\/ResourceTypeEngine\.js$/,
      /\/packages\/MJCoreEntities\/dist\/engines\/GeoDataEngine\.js$/,
      /\/packages\/MJCoreEntities\/dist\/engines\/TypeTablesCache\.js$/,
      /\/packages\/MJCoreEntities\/dist\/engines\/PermissionEngine\.js$/,
      /\/packages\/MJCoreEntities\/dist\/generated\/queries\//,
      // Server-only generated remote operation classes and engine (never executed in MobileApp).
      /\/packages\/MJCoreEntities\/dist\/engines\/RemoteOperationEngineBase\.js$/,
      /\/packages\/MJCoreEntities\/dist\/generated\/remote_operations\.js$/,
    ],
    rationale:
      'Strips Zod schemas, spreadsheet/deck/document/office engines, permission providers, and server/desktop engines while preserving generated/entities/__mj.js.',
  }),
  createManifestEntry({
    id: 'realtime-unsupported-drivers',
    stubFile: 'realtime-drivers-noop.cjs',
    ownerPackage: '@memberjunction/ai-realtime-client',
    category: 'unsupported-transport',
    matchKind: 'path',
    group: 'realtime-drivers',
    patterns: [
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
    ],
    rationale:
      'WebSocket+PCM16 realtime voice drivers require a Web Audio plane absent on Hermes; no-op Load* guards keep RealtimeSessionRuntime evaluation clean.',
  }),
  createManifestEntry({
    id: 'react-runtime-desktop-compiler',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/react-runtime',
    category: 'desktop-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [
      // Interactive components execute inside sandboxed DomComponentHost WebView on mobile;
      // viewing-utilities.js is routed to VIEWING_UTILITIES_STUB above.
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
    ],
    rationale:
      'Desktop component compiler, registry, and browser script loaders are unused on mobile; interactive components compile inside DomComponentHost WebView.',
  }),
  createManifestEntry({
    id: 'artifacts-core-dist',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/artifacts-core',
    category: 'desktop-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [/\/packages\/UI\/artifacts-core\/dist\//],
    rationale:
      'Desktop/server headless artifact engines (sheets, slides, PPTX, docs, office) unused on Hermes.',
  }),
  createManifestEntry({
    id: 'realtime-client-unused-subtrees',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/ai-realtime-client',
    category: 'unsupported-transport',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [
      // Direct client-side realtime voice drivers, base clients, PCM audio, and test harnesses
      // (MobileApp is LiveKit-only per ADR-2; all voice providers are bridged server-side).
      /\/packages\/AI\/RealtimeClient\/dist\/generic\//,
      /\/packages\/AI\/RealtimeClient\/dist\/audio\//,
      /\/packages\/AI\/RealtimeClient\/dist\/testing\//,
      // Direct WebRTC clients unused once LiveKit server-bridged voice replaces them.
      /\/packages\/AI\/RealtimeClient\/dist\/drivers\/openAIRealtimeClient\.js$/,
      /\/packages\/AI\/RealtimeClient\/dist\/drivers\/openAILiveClient\.js$/,
    ],
    rationale:
      'Direct client-side realtime drivers, PCM audio pipelines, and test harnesses are unused once LiveKit server-bridged voice replaces them (ADR-2).',
  }),
  createManifestEntry({
    id: 'livekit-desktop-and-unused-helpers',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/livekit-room-core',
    category: 'desktop-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [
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
      // Browser-only LiveKit WASM/Canvas processors and web React hooks.
      /\/node_modules\/@livekit\/krisp-noise-filter\//,
      /\/node_modules\/@livekit\/track-processors\//,
      /\/node_modules\/@livekit\/components-react\//,
      /\/node_modules\/@livekit\/components-core\//,
      // Unused/deprecated @livekit/react-native UI/hooks/E2EE exports (MobileApp only imports registerGlobals, AudioSession, AndroidAudioTypePresets, VideoTrack).
      /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/components\/(?:BarVisualizer|LiveKitRoom|VideoView|ViewPortDetector)\.(?:js|ts|tsx)$/,
      /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/e2ee\//,
      /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/audio\/(?:MediaRecorder|AudioManagerLegacy)\.(?:js|ts|tsx)$/,
      /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/hooks(?:\.(?:js|ts|tsx)|\/)/,
      /\/node_modules\/@livekit\/react-native\/(?:lib\/module|src)\/use(?:Participant|Room)\.(?:js|ts|tsx)$/,
    ],
    rationale:
      'Desktop/web LiveKitRoomCore preview/scheduling helpers, browser LiveKit processors, and unused @livekit/react-native hooks/E2EE wrappers.',
  }),
  createManifestEntry({
    id: 'ai-core-server-bases',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/ai',
    category: 'server-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [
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
    ],
    rationale:
      'Server-only AI provider base classes and realtime relay servers are never executed inside the mobile client.',
  }),
  createManifestEntry({
    id: 'base-ai-engine-realtime-cost',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/ai-engine-base',
    category: 'server-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [
      /\/packages\/AI\/BaseAIEngine\/dist\/RealtimeCostLines\.js$/,
      /\/packages\/AI\/BaseAIEngine\/dist\/RealtimeUsageRecord\.js$/,
    ],
    rationale:
      'Server-only realtime cost and usage calculation helpers are never executed inside the mobile client.',
  }),
  createManifestEntry({
    id: 'ai-core-plus-server-engines',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/ai-core-plus',
    category: 'server-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [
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
      /\/packages\/AI\/CorePlus\/dist\/workflow-draft\//,
    ],
    rationale:
      'Server-side AI agent governance, policy, workflow, and task-graph modules are executed solely in MJAPI.',
  }),
  createManifestEntry({
    id: 'ai-vectors-dist',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/ai-vectors',
    category: 'server-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [/\/packages\/AI\/Vectors\//],
    rationale:
      'Server-side vector indexing and embedding pipelines are never invoked from MobileApp.',
  }),
  createManifestEntry({
    id: 'actions-base-dist',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/actions-base',
    category: 'server-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [/\/packages\/Actions\/Base\/dist\//],
    rationale:
      'Action base runtime executes exclusively on MJAPI; catches direct workspace dist paths.',
  }),
  createManifestEntry({
    id: 'mjcore-sql-filter-implementations',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/core',
    category: 'server-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [/\/packages\/MJCore\/dist\/generic\/runQuerySQLFilterImplementations\.js$/],
    rationale:
      'Server-only RunQuery SQL template filter implementations; compositeFilterSQL.js and fieldSecuritySQLGate.js stay unstubbed.',
  }),
  createManifestEntry({
    id: 'sql-dialect-server-helpers',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/sql-dialect',
    category: 'server-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [
      /\/packages\/SQLDialect\/dist\/postgresqlAutoQuote\.js$/,
      /\/packages\/SQLDialect\/dist\/postgresqlRestarLayeredOuter\.js$/,
      /\/packages\/SQLDialect\/dist\/indexCatalog\.js$/,
    ],
    rationale:
      'Server-only PostgreSQL SQL-rewriting and index-catalog helpers inside SQLDialect are unused in MobileApp.',
  }),
  createManifestEntry({
    id: 'dashboards-core-desktop-editors',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/dashboards-core',
    category: 'desktop-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [
      /\/packages\/UI\/dashboards-core\/dist\/dashboard-layout-editor\.js$/,
      /\/packages\/UI\/dashboards-core\/dist\/dashboard-layout-preview\.js$/,
      /\/packages\/UI\/dashboards-core\/dist\/part-inputs-editor\.js$/,
    ],
    rationale:
      'Desktop dashboard layout editor and preview helpers are unused on mobile where dashboards render read-only.',
  }),
  createManifestEntry({
    id: 'interactive-components-forms',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/interactive-components',
    category: 'desktop-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [/\/packages\/InteractiveComponents\/dist\/forms\//],
    rationale:
      'Authoring and scaffold form helpers inside interactive-components are unused by the MobileApp runtime.',
  }),
]);

// Derived pattern lists preserved for backwards compatibility with existing tests/consumers.
const MJ_CORE_ENTITIES_STUB_PATTERNS = Object.freeze(
  STUB_MANIFEST.filter((e) => e.group === 'mj-core-entities').flatMap((e) => e.patterns ?? []),
);
const REALTIME_DRIVER_NOOP_PATTERNS = Object.freeze(
  STUB_MANIFEST.filter((e) => e.group === 'realtime-drivers').flatMap((e) => e.patterns ?? []),
);
const TRANSITIVE_SERVER_STUB_PATTERNS = Object.freeze(
  STUB_MANIFEST.filter((e) => e.group === 'transitive-server').flatMap((e) => e.patterns ?? []),
);

const SPECIFIER_RULES = STUB_MANIFEST.filter((e) => e.matchKind === 'specifier');
const PATH_RULES = STUB_MANIFEST.filter((e) => e.matchKind === 'path' || e.matchKind === 'custom');

function matchesSpecifierRule(entry, moduleName) {
  if (entry.exactSpecifiers && entry.exactSpecifiers.includes(moduleName)) {
    return true;
  }
  if (entry.specifiers) {
    return entry.specifiers.some((spec) => moduleName === spec || moduleName.startsWith(`${spec}/`));
  }
  return false;
}

function matchesPathRule(entry, normalizedPath) {
  if (entry.matchKind === 'custom' && typeof entry.predicate === 'function') {
    return entry.predicate(normalizedPath);
  }
  if (entry.patterns) {
    return entry.patterns.some((pattern) => pattern.test(normalizedPath));
  }
  return false;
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
 * Given a requested module specifier and its resolved absolute path (if available),
 * returns an override stub file path or `null` to keep normal Metro resolution.
 *
 * @param {string} moduleName Raw import specifier.
 * @param {string | null | undefined} resolvedFilePath Normal Metro resolved file path.
 * @returns {string | null} Stub file path or `null`.
 */
function ResolveMobileBundleDietStub(moduleName, resolvedFilePath) {
  for (const entry of SPECIFIER_RULES) {
    if (matchesSpecifierRule(entry, moduleName)) {
      return entry.stubPath;
    }
  }

  const normalized = toPosix(resolvedFilePath);
  if (!normalized) {
    return null;
  }

  for (const entry of PATH_RULES) {
    if (matchesPathRule(entry, normalized)) {
      return entry.stubPath;
    }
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
  STUBS_DIR,
  STUB_MANIFEST,
  FORBIDDEN_SERVER_PACKAGES,
  EMPTY_MODULE_STUB,
  CORE_ENTITIES_NOOP_STUB,
  GOOGLE_GENAI_STUB,
  DATE_FNS_STUB,
  LODASH_SHIM_STUB,
  DATABASE_PROVIDER_BASE_STUB,
  VIEWING_UTILITIES_STUB,
  ARTIFACTS_CORE_STUB,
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
