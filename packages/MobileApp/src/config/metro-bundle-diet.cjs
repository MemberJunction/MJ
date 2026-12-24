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
const AI_VECTORS_MEMORY_STUB = path.join(STUBS_DIR, 'ai-vectors-memory-stub.cjs');
const LIMITS_DIAGNOSTICS_STUB = path.join(STUBS_DIR, 'limits-diagnostics-stub.cjs');
const RUNAWAY_GOVERNANCE_STUB = path.join(STUBS_DIR, 'runaway-governance-stub.cjs');
const ACORN_STUB = path.join(STUBS_DIR, 'acorn-stub.cjs');
const REALTIME_DRIVERS_NOOP_STUB = path.join(STUBS_DIR, 'realtime-drivers-noop.cjs');
const VIEWING_CORE_UNUSED_STUB = path.join(STUBS_DIR, 'viewing-core-unused.mjs');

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
  const match = normalized.match(/\/packages\/UI\/viewing-core\/dist\/(.+\.js)$/);
  if (!match) {
    return false;
  }
  return !VIEWING_CORE_MOBILE_KEEP_FILES.has(match[1]);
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
    id: 'tours-runtime-specifier',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/tours-runtime',
    category: 'desktop-only',
    matchKind: 'specifier',
    specifiers: ['@memberjunction/tours-runtime'],
    rationale:
      'Guided tours are an Explorer desktop overlay with no mobile runtime surface.',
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
      'Keeps only the 5 planner/formatter files mobile Data Explorer executes while collapsing unused `export *` barrel targets to empty ESM.',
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
      /\/packages\/MJCoreEntities\/dist\/engines\/TypeTablesCache\.js$/,
      /\/packages\/MJCoreEntities\/dist\/generated\/queries\//,
    ],
    rationale:
      'Strips Zod schemas, spreadsheet/deck/document engines, permission providers, and server/desktop engines while preserving generated/entities/__mj.js.',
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
      /\/packages\/AI\/Core\/dist\/generic\/errorAnalyzer\.js$/,
      /\/packages\/AI\/Core\/dist\/generic\/openAICompatibleTools\.js$/,
      /\/packages\/AI\/Core\/dist\/generic\/thinkingStreamExtractor\.js$/,
    ],
    rationale:
      'Server-only AI provider base classes and realtime relay servers are never executed inside the mobile client.',
  }),
  createManifestEntry({
    id: 'ai-core-plus-server-engines',
    stubFile: 'empty-module.cjs',
    ownerPackage: '@memberjunction/ai-core-plus',
    category: 'server-only',
    matchKind: 'path',
    group: 'transitive-server',
    patterns: [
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
      /\/packages\/AI\/CorePlus\/dist\/workflow-budget\.js$/,
      /\/packages\/AI\/CorePlus\/dist\/task-graph\//,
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
  AI_VECTORS_MEMORY_STUB,
  LIMITS_DIAGNOSTICS_STUB,
  RUNAWAY_GOVERNANCE_STUB,
  ACORN_STUB,
  REALTIME_DRIVERS_NOOP_STUB,
  VIEWING_CORE_UNUSED_STUB,
  VIEWING_CORE_MOBILE_KEEP_FILES,
  MJ_CORE_ENTITIES_STUB_PATTERNS,
  REALTIME_DRIVER_NOOP_PATTERNS,
  TRANSITIVE_SERVER_STUB_PATTERNS,
  CanonicalizeRxjsSpecifier,
  ResolveRxjsEsm5IndexPath,
  ResolveMobileBundleDietStub,
  CreateMobileBundleDietResolver,
};
