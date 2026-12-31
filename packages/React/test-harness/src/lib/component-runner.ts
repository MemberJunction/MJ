import { createRequire } from 'module';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserManager } from './browser-context';
import { CreateRunViewResultNormalizer, ROW_TYPE_HINTS_KEY, WithRowTypeHints } from './row-type-shaping';
import type { HintedRunViewResult, RowTypeHintParams, RunViewBridge, RunViewResultNormalizer } from './row-type-shaping';
import {
  RunAccessibilityAudit,
  ToHarnessAccessibilityViolations,
  type AccessibilityAuditOptions,
  type AccessibilityAuditResult,
} from './accessibility-audit';
import { Metadata, RunView, RunQuery, LogError } from '@memberjunction/core';

// ESM compatibility: require is not available in ESM, use createRequire
// See: https://nodejs.org/api/module.html#modulecreaterequirefilename
const _require = createRequire(import.meta.url);
const _thisDir = dirname(fileURLToPath(import.meta.url));
import type { RunViewParams, RunQueryParams, UserInfo, RunViewResult, RunQueryResult, BaseEntity, EntityInfo } from '@memberjunction/core';
import { ComponentLinter, ResolveTsxLanguageInfo, Violation, type ComponentTarget, type LinterOptions } from '@memberjunction/react-linter';
import {
  ComponentSpec,
  ComponentUtilities,
  SimpleAITools,
  SimpleExecutePromptParams,
  SimpleExecutePromptResult,
  SimpleEmbedTextParams,
  SimpleEmbedTextResult,
  SimpleExecuteViewParams,
  SimpleExecuteQueryParams,
  SimpleQuerySearchParams,
  SimpleQuerySelector,
  SimpleViewSearchParams,
  SimpleViewSelector,
  ComponentObject,
  SimpleEntityInfo
} from '@memberjunction/interactive-component-types';
import { MJComponentLibraryEntity, ComponentMetadataEngine } from '@memberjunction/core-entities';
import {
  CreateInRealmQueryingTransport,
  CreateInRealmViewingTransport,
  CreateQueryingUtilities,
  CreateViewingUtilities,
  type ExternalLibraryConfig,
} from '@memberjunction/react-runtime';
import { SimpleVectorService } from '@memberjunction/ai-vectors-memory';
import { AIEngine } from '@memberjunction/aiengine';
import { MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';
 

/**
 * Field properties carried into the browser's mock metadata.
 *
 * `EntityFieldInfo` exposes ~77 own properties at runtime. The list below is the subset the
 * in-page React runtime actually reads — derived from its bundle, not assumed — plus a few
 * cheap scalars component code plausibly touches (`Sequence`, `AllowsNull`, `DefaultInView`,
 * `Description`). Everything omitted is a server-side concern: search predicates, generated
 * form layout, schema auto-update settings. None of it is reachable from component code.
 *
 * Note that several of the most frequently read names — `CodeName`, `TSType`,
 * `DisplayNameOrName`, `NeedsQuotes` — are prototype GETTERS. Serialization to the browser
 * has never carried prototype members, so they are already `undefined` in the page today;
 * they are listed here only so that a build which promotes them to own properties keeps
 * working.
 */
const BROWSER_FIELD_PROPERTIES: ReadonlySet<string> = new Set([
  'ID', 'EntityID', 'Name', 'DisplayName', 'Description', 'Sequence',
  'Type', 'Length', 'MaxLength', 'Precision', 'Scale', 'AllowsNull', 'DefaultValue',
  'IsPrimaryKey', 'IsUnique', 'IsVirtual', 'IsNameField', 'DefaultInView',
  'ExtendedType', 'ValueListType', 'EntityFieldValues',
  'RelatedEntityID', 'RelatedEntity', 'RelatedEntityFieldName',
  'CodeName', 'TSType',
]);

/**
 * Builds the entity metadata handed to the browser context.
 *
 * Replaces a `JSON.parse(JSON.stringify(entities))` deep clone, which was there to strip
 * functions before the value reached `page.evaluate`. Playwright already does that — it
 * serializes the argument itself and takes only own enumerable properties — so the round
 * trip was redundant, and strictly worse in one respect: `JSON.stringify` throws on a
 * circular graph, and the caller's catch then yields an EMPTY entity list silently, where
 * Playwright would have handled the cycle by reference.
 *
 * The projection matters more than the clone removal. `page.evaluate` does not JSON-encode
 * its argument; it walks the graph building a tagged protocol representation, so every
 * property becomes additional objects and the cost scales with NODE COUNT rather than byte
 * size. Field objects dominate that count: an entity with 1,043 fields at ~77 properties
 * each contributes ~80,000 property slots on its own.
 *
 * Measured against a client with 363 entities and 32,209 fields: the injection blocked the
 * event loop for ~18s and allocated ~2.6GB, tripping the caller's memory watchdog before the
 * component rendered. With the caller also narrowing to the 7 entities a component declares,
 * projecting fields took that injection from 1,059ms to 321ms — 23 of 77 properties kept,
 * 75% smaller — and halved total component-test time.
 *
 * Entity-level properties are kept as the entity's `toJSON()` gives them, or as-is for a plain
 * object; only `Fields` is projected. The input is never mutated.
 */
function projectEntitiesForBrowser(entities: readonly unknown[]): unknown[] {
  if (!Array.isArray(entities) || entities.length === 0) {
    return entities as unknown[];
  }

  return entities.map(entity => {
    if (!entity || typeof entity !== 'object') return entity;

    const source = entity as Record<string, unknown> & { toJSON?: () => Record<string, unknown> };
    // toJSON() leaves out private caches, such as the IS-A ancestor memo that holds the provider
    // and its database pool, which page.evaluate cannot copy.
    const projected: Record<string, unknown> = typeof source.toJSON === 'function' ? source.toJSON() : { ...source };
    const fields = source.Fields;

    if (Array.isArray(fields)) {
      projected.Fields = fields.map(field => {
        if (!field || typeof field !== 'object') return field;
        const slim: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(field as Record<string, unknown>)) {
          if (BROWSER_FIELD_PROPERTIES.has(key)) slim[key] = value;
        }
        return slim;
      });
    }

    return projected;
  });
}

/**
 * Pre-resolve a component spec for browser execution
 * Converts registry components to embedded format with all code included
 */
async function preResolveComponentSpec(
  spec: ComponentSpec,
  contextUser?: UserInfo
): Promise<ComponentSpec> {
  // If already embedded with code, return as-is
  if (spec.location === 'embedded' && spec.code) {
    return spec;
  }

  // For registry components, we need to fetch and embed everything
  if (spec.location === 'registry' && spec.registry) {
    // In test harness context, we likely don't have GraphQL access
    // Registry components would need to be pre-resolved before being passed to test harness
    console.warn(`Registry component ${spec.name} cannot be resolved in test harness context - GraphQL not available`);
    console.warn('Registry components should be pre-resolved before passing to test harness');
    
    // Return the spec as-is, which will likely fail in browser but at least won't crash here
    return spec;
  }

  // For other types, return as-is
  return spec;
}

/**
 * Row ceilings applied to the data bridges the component under test calls through
 * (`__mjRunView`, `__mjRunViews`, `__mjRunQuery`).
 *
 * A test run only needs enough rows to render and be looked at, so the harness does not
 * honour an unbounded request. `MaxRows` is applied at the SQL level by the provider, so
 * the surplus is never produced rather than fetched and discarded — which matters because
 * a bridge result is serialized in Node, shipped over CDP and rehydrated in Chromium,
 * leaving several resident copies of the same data.
 */
export interface DataCapOptions {
  /** Ceiling for `RunView` / `RunViews`. @default 1000 */
  runViewMaxRows?: number;
  /** Ceiling for `RunQuery`. @default 1000 */
  runQueryMaxRows?: number;
}

/**
 * One data call made by the component under test, recorded by the harness bridges.
 *
 * Lets a caller tell apart failure modes that a screenshot alone cannot: a component
 * showing no data because its query returned zero rows is an upstream data or parameter
 * problem, while one showing no data after rows *were* returned is a render or binding
 * bug.
 */
/**
 * Machine-readable identity of what a data call resolved to.
 *
 * Field names mirror `ComponentSpec.dataRequirements` (`ComponentQueryDataRequirement.name`
 * / `.categoryPath`, `ComponentEntityDataRequirement.name`) so a caller can correlate what
 * a component declared against what it actually called, without parsing a display string.
 *
 * It mirrors that vocabulary rather than referencing the spec, because a record must be
 * able to describe a call that appears nowhere in `dataRequirements`.
 */
export interface DataAccessIdentity {
  /** Entity name — corresponds to `ComponentEntityDataRequirement.name`. */
  entityName?: string;
  /** Query name — corresponds to `ComponentQueryDataRequirement.name`. Not unique alone. */
  queryName?: string;
  /** Category path that disambiguates `queryName` — `ComponentQueryDataRequirement.categoryPath`. */
  categoryPath?: string;
  /** Present when the call named a query by ID, which takes precedence over name. */
  queryId?: string;
  /** Present when the call named a saved view by ID. */
  viewId?: string;
  /** Present when the call named a saved view by name. */
  viewName?: string;
}

export interface DataAccessRecord {
  kind: 'RunView' | 'RunViews' | 'RunQuery';
  /**
   * Human/LLM-readable rendering of {@link identity} — a category-qualified query path,
   * or the view/entity a `RunView` resolved to. For display and prompts; use `identity`
   * for matching.
   */
  target: string;
  /** Structured identity, for correlating against declared data requirements. */
  identity: DataAccessIdentity;
  /** Rows actually handed to the component. */
  rowsReturned: number;
  /**
   * Rows the query would have produced without the harness ceiling, when the provider
   * reports it (`TotalRowCount`). Equal to `rowsReturned` when nothing was capped.
   */
  totalRowCount?: number;
  /** True when the harness ceiling reduced the result below what the source held. */
  capped: boolean;
  /** Ceiling actually applied to this call. */
  appliedMaxRows?: number;
  /** `MaxRows` the component asked for, when it asked for one. */
  requestedMaxRows?: number;
  /** Wall-clock duration of the call, in milliseconds. */
  durationMs: number;
  /** Present when the call failed; the bridge returns an empty result set in that case. */
  error?: string;
}

/** Default row ceiling for `RunView` / `RunViews`. @see DataCapOptions */
export const DEFAULT_RUN_VIEW_MAX_ROWS = 1000;

/** Default row ceiling for `RunQuery`. @see DataCapOptions */
export const DEFAULT_RUN_QUERY_MAX_ROWS = 1000;

/**
 * Resolves the `MaxRows` to send for one data call.
 *
 * Clamps downward only: a component asking for 50 rows still gets 50, while one asking for
 * nothing or for more than the ceiling gets the ceiling. A nonsensical request (zero,
 * negative, non-numeric) is treated as absent.
 *
 * Returns the requested value alongside the applied one, so a capped call can report what
 * the component wanted.
 *
 * Pure (no I/O) so it can be unit-tested without launching a browser.
 */
export function ResolveDataCapMaxRows(
  requested: number | undefined,
  ceiling: number
): { applied: number; requested?: number } {
  const validRequest =
    typeof requested === 'number' && Number.isFinite(requested) && requested > 0 ? requested : undefined;
  return {
    applied: validRequest === undefined ? ceiling : Math.min(validRequest, ceiling),
    requested: validRequest,
  };
}

/**
 * Builds a {@link DataAccessRecord} from a completed provider call.
 *
 * `TotalRowCount` is the provider's count of rows the query would have produced without
 * paging, making it the denominator for "capped at N of M". Providers that omit it, or
 * leave it equal to `RowCount`, yield `capped: false` rather than a guess.
 *
 * A result with `Success: false` is a failed call, not an empty one: its `ErrorMessage` is
 * recorded as `error`. Providers return a client-database timeout this way rather than
 * throwing, and recording it as a 0-row success reads as "no data" downstream.
 *
 * Pure (no I/O) so it can be unit-tested without launching a browser.
 */
export function BuildDataAccessRecord(
  kind: DataAccessRecord['kind'],
  resolved: { target: string; identity: DataAccessIdentity },
  result: { Success?: boolean; ErrorMessage?: string; Results?: any[]; TotalRowCount?: number } | undefined,
  maxRows: { applied: number; requested?: number },
  durationMs: number
): DataAccessRecord {
  const rowsReturned = result?.Results?.length ?? 0;
  const total = typeof result?.TotalRowCount === 'number' ? result.TotalRowCount : undefined;
  return {
    kind,
    target: resolved.target,
    identity: resolved.identity,
    rowsReturned,
    totalRowCount: total,
    capped: total !== undefined && total > rowsReturned,
    appliedMaxRows: maxRows.applied,
    requestedMaxRows: maxRows.requested,
    durationMs,
    ...(result?.Success === false && { error: result.ErrorMessage || 'the call failed with no error message' }),
  };
}

/** Start time of each data call that has not returned yet. */
const pendingDataCalls = new WeakMap<DataAccessRecord, number>();
/** Records that are final: returned, or reported as still running when the test ended. */
const settledDataCalls = new WeakSet<DataAccessRecord>();

/**
 * Adds a record for a data call as it starts, so a call still running when the test ends is
 * reported instead of missing. {@link SettleDataAccessRecord} fills it in when the call returns;
 * {@link FinalizePendingDataAccess} marks it if it has not by the time the result is built.
 */
export function StartDataAccessRecord(
  dataAccess: DataAccessRecord[],
  kind: DataAccessRecord['kind'],
  resolved: { target: string; identity: DataAccessIdentity },
  maxRows: { applied: number; requested?: number },
  now: number = Date.now()
): DataAccessRecord {
  const record: DataAccessRecord = {
    kind,
    target: resolved.target,
    identity: resolved.identity,
    rowsReturned: 0,
    capped: false,
    appliedMaxRows: maxRows.applied,
    requestedMaxRows: maxRows.requested,
    durationMs: 0,
  };
  pendingDataCalls.set(record, now);
  dataAccess.push(record);
  return record;
}

/**
 * Completes a started record with the call's outcome. A record already reported as still running
 * is left as it was: the result the caller received said so, and must not change afterwards.
 */
export function SettleDataAccessRecord(placeholder: DataAccessRecord, outcome: DataAccessRecord): void {
  if (settledDataCalls.has(placeholder)) return;
  pendingDataCalls.delete(placeholder);
  settledDataCalls.add(placeholder);
  Object.assign(placeholder, outcome);
}

/**
 * Marks every call still running when the test finishes as failed, with how long it had run.
 * Without this, a slow query reads as "the component made no data calls".
 */
export function FinalizePendingDataAccess(dataAccess: DataAccessRecord[], now: number = Date.now()): void {
  for (const record of dataAccess) {
    const startedAt = pendingDataCalls.get(record);
    if (startedAt === undefined) continue;
    pendingDataCalls.delete(record);
    settledDataCalls.add(record);
    record.durationMs = now - startedAt;
    record.error = `still running after ${(record.durationMs / 1000).toFixed(1)}s when the test finished`;
  }
}

/** Debug-log suffix naming the cap, e.g. ` (capped at 1000 of 205802)`. Empty when uncapped. */
export function DescribeDataCap(record: DataAccessRecord): string {
  return record.capped ? ` (capped at ${record.rowsReturned} of ${record.totalRowCount})` : '';
}

/**
 * Normalizes a category path and appends a leaf name, e.g. (`/MJ/AI/Agents/`, `Foo`) →
 * `/MJ/AI/Agents/Foo`. Tolerates missing or doubled slashes on either side.
 */
function joinCategoryPath(categoryPath: string, name: string): string {
  // Trimmed by scanning rather than /^\/+|\/+$/g, which backtracks quadratically on long runs of '/'
  let start = 0;
  let end = categoryPath.length;
  while (start < end && categoryPath[start] === '/') start++;
  while (end > start && categoryPath[end - 1] === '/') end--;
  const trimmed = categoryPath.slice(start, end);
  return trimmed.length === 0 ? `/${name}` : `/${trimmed}/${name}`;
}

/**
 * Names the query a `RunQuery` call resolved to, as both a display string and a structured
 * {@link DataAccessIdentity}.
 *
 * A query name is not unique on its own — name and category path identify a query together
 * — so the display form is category-qualified.
 *
 * Precedence mirrors how `RunQuery` itself resolves: `QueryID` wins and `QueryName` is
 * ignored when both are supplied, so the ID is reported as the identity and the supplied
 * name is kept only as a label. `identity` retains every part the caller passed, so a
 * correlation by name and path still works when an ID drove the resolution.
 */
export function ResolveQueryTarget(params: {
  QueryID?: string;
  QueryName?: string;
  CategoryPath?: string;
  CategoryID?: string;
}): { target: string; identity: DataAccessIdentity } {
  // `identity` records what the caller supplied, so a correlation against declared
  // requirements can match on name+categoryPath even when an ID drove the resolution.
  const identity: DataAccessIdentity = {};
  if (params.QueryID) identity.queryId = params.QueryID;
  if (params.QueryName) identity.queryName = params.QueryName;
  if (params.CategoryPath) identity.categoryPath = params.CategoryPath;

  if (params.QueryID) {
    return {
      target: params.QueryName
        ? `${params.QueryName} (resolved by QueryID ${params.QueryID})`
        : `QueryID ${params.QueryID}`,
      identity,
    };
  }
  if (params.QueryName) {
    if (params.CategoryPath) {
      return { target: joinCategoryPath(params.CategoryPath, params.QueryName), identity };
    }
    if (params.CategoryID) {
      return { target: `${params.QueryName} (CategoryID ${params.CategoryID})`, identity };
    }
    // Neither qualifier given: the name is all the caller supplied, so it is all we can
    // report — flagged, because this is the ambiguous case rather than a resolved identity.
    return { target: `${params.QueryName} (uncategorized)`, identity };
  }
  return { target: 'unknown', identity };
}

/** Display-only form of {@link ResolveQueryTarget}. */
export function DescribeQueryTarget(params: {
  QueryID?: string;
  QueryName?: string;
  CategoryPath?: string;
  CategoryID?: string;
}): string {
  return ResolveQueryTarget(params).target;
}

/**
 * Names the view a `RunView` call resolved to, as both a display string and a structured
 * {@link DataAccessIdentity}.
 *
 * Follows `RunViewParams`' own precedence — `ViewEntity` → `ViewID` → `ViewName` →
 * `EntityName` — where each earlier field causes the later ones to be ignored. Reporting
 * `EntityName` regardless would name something the call did not resolve by.
 */
export function ResolveViewTarget(params: {
  ViewEntity?: unknown;
  ViewID?: string;
  ViewName?: string;
  EntityName?: string;
}): { target: string; identity: DataAccessIdentity } {
  const identity: DataAccessIdentity = {};
  if (params.EntityName) identity.entityName = params.EntityName;
  if (params.ViewID) identity.viewId = params.ViewID;
  if (params.ViewName) identity.viewName = params.ViewName;

  const entitySuffix = params.EntityName ? ` on ${params.EntityName}` : '';
  if (params.ViewEntity) return { target: `saved view via ViewEntity${entitySuffix}`, identity };
  if (params.ViewID) return { target: `ViewID ${params.ViewID}${entitySuffix}`, identity };
  if (params.ViewName) return { target: `view "${params.ViewName}"${entitySuffix}`, identity };
  return { target: params.EntityName || 'unknown', identity };
}

/** Display-only form of {@link ResolveViewTarget}. */
export function DescribeViewTarget(params: {
  ViewEntity?: unknown;
  ViewID?: string;
  ViewName?: string;
  EntityName?: string;
}): string {
  return ResolveViewTarget(params).target;
}

/**
 * Browser-execution options for {@link ComponentRunner}. Extends {@link LinterOptions}
 * (which carries `componentSpec`, `contextUser`, `entityMetadata`, `utilities` —
 * the fields the static linter reads) with Playwright-specific runtime fields
 * (timeouts, page-ready hooks, screenshot mode). The browser harness happens
 * to run the linter as a prelude, so accepting a superset keeps the call sites
 * tidy without leaking browser concerns into the linter package.
 */
export interface ComponentExecutionOptions extends LinterOptions {
  componentSpec: ComponentSpec;
  props?: Record<string, any>;
  setupCode?: string;
  timeout?: number;
  renderWaitTime?: number; // Default 500ms for render completion
  asyncErrorWaitTime?: number; // Default 1000ms for async errors
  waitForSelector?: string;
  waitForLoadState?: 'load' | 'domcontentloaded' | 'networkidle';
  contextUser: UserInfo;
  isRootComponent?: boolean;
  debug?: boolean;

  /**
   * Initial per-user settings to seed the component's `savedUserSettings` prop
   * with. Mirrors what the production host loads from `UserInfoEngine`. The
   * component's `onSaveUserSettings` callback merges each payload into this
   * snapshot in place (null/undefined values remove the key — same semantics as
   * the production host) so tests can inspect persisted preferences after
   * interactions. Defaults to `{}`.
   */
  savedUserSettings?: Record<string, unknown>;

  /**
   * Optional callback invoked with the live Playwright page after the component
   * has rendered successfully. The page remains open until this callback resolves,
   * allowing the caller to perform interactions (clicks, form fills, etc.) and
   * inspect the post-interaction state.
   *
   * The callback receives the Playwright Page object and the execution result
   * captured so far. Any errors thrown inside the callback are caught and added
   * to the result's error array — they do not prevent the result from being returned.
   *
   * @example
   * const result = await harness.testComponent({
   *   ...options,
   *   onPageReady: async (page, result) => {
   *     const buttons = await page.locator('button').all();
   *     for (const btn of buttons) {
   *       await btn.click();
   *       await page.waitForTimeout(500);
   *     }
   *   }
   * });
   */
  onPageReady?: (page: any, result: ComponentExecutionResult) => Promise<void>;

  /**
   * Optional pre-loaded component libraries (bypasses `ComponentMetadataEngine.Instance.Config`
   * when running in DB-less unit/integration environments).
   */
  componentLibraries?: MJComponentLibraryEntity[];

  /**
   * When true, the final screenshot captures the entire scrollable page content
   * (Playwright's `fullPage: true`) instead of only the viewport. Use this when
   * testing tall components (dashboards, long forms) where viewport-only
   * screenshots can cut off content below the fold.
   *
   * Defaults to false to preserve existing behavior for other harness users.
   */
  fullPageScreenshot?: boolean;

  /**
   * When true, the harness wraps `utilities.rv.RunView`, `RunViews`, and
   * `rq.RunQuery` with tracking counters and waits for all in-flight data
   * calls to complete before capturing the screenshot.
   *
   * "Data idle" is defined as: pending call count has been 0 for at least
   * `dataIdleStabilizationMs` (default 750ms). This debounced approach
   * handles cascading calls where one RunView's results trigger another
   * (e.g., load claims → extract policy IDs → load policies).
   *
   * If no data calls are made within the initial render + async wait period,
   * the screenshot is taken immediately (no extra delay).
   *
   * Defaults to false to preserve existing behavior.
   */
  waitForDataIdle?: boolean;

  /**
   * How long (ms) pending must remain at 0 before declaring data idle.
   * Higher values are safer for deeply cascading call chains but add latency.
   * Only used when `waitForDataIdle` is true.
   * @default 750
   */
  dataIdleStabilizationMs?: number;

  /**
   * Maximum time (ms) to wait for data idle before giving up and taking
   * the screenshot anyway. Prevents hanging on components that never finish
   * loading (e.g., infinite polling, broken error handling).
   * Only used when `waitForDataIdle` is true.
   * @default 15000
   */
  dataIdleTimeoutMs?: number;

  /**
   * Row ceilings for the data bridges. Omitted fields fall back to
   * {@link DEFAULT_RUN_VIEW_MAX_ROWS} /
   * {@link DEFAULT_RUN_QUERY_MAX_ROWS} (1000).
   *
   * A component asking for fewer rows than the ceiling keeps its own smaller number;
   * the ceiling only ever clamps downward.
   */
  dataCaps?: DataCapOptions;

  /**
   * Optional accessibility audit executed against the rendered Playwright page
   * using axe-core. Pass `true` for default WCAG 2.0/2.1 AA serious/critical blocking
   * checks, or an options object for custom rules/tags/thresholds.
   */
  accessibilityAudit?: boolean | AccessibilityAuditOptions;
}

/**
 * One error recorded inside the page for {@link ComponentRunner} to collect after the run.
 * `type` selects the rule the error is reported under.
 */
interface BrowserRuntimeErrorEntry {
  message: string;
  stack?: string;
  type: string;
  phase?: string;
  source?: Violation['source'];
}

/** One distinct runtime error collected from the page, with how often it occurred. */
interface CollectedRuntimeError {
  /** The message as reported, with "(occurred N times)" appended when N > 1. */
  message: string;
  /** The message without the occurrence suffix, which identifies the error across collections. */
  baseMessage: string;
  stack?: string;
  componentStack?: string;
  source?: string;
  type?: string;
  rule?: string;
  occurrences: number;
}

/** A runtime error as reported in {@link ComponentExecutionResult.errors}. */
type RuntimeErrorViolation = {
  message: string;
  severity: Violation['severity'];
  rule: string;
  line: number;
  column: number;
  source?: Violation['source'];
  stack?: string;
  componentStack?: string;
};

/** The harness's own globals on the page's `window`. */
interface HarnessPageGlobals {
  __testHarnessRuntimeErrors?: BrowserRuntimeErrorEntry[];
  __testHarnessTestFailed?: boolean;
}

/** One failed entry in the component manager's load result. */
interface ComponentLoadFailure {
  componentName: string;
  error: string;
  phase?: string;
}

/**
 * Rule for a call to a component utility the harness was not given (for example
 * `utilities.ai` when the caller passes no AI tools). The call cannot be tested here,
 * which is a limit of the harness, not a defect in the component.
 */
export const SANDBOX_UTILITY_UNAVAILABLE_RULE = 'sandbox-utility-unavailable';

/**
 * Rule of the warning raised when the component made a request the harness's network allowlist
 * refused. The page may reach only the runtime and component-library CDNs; data comes through the
 * harness's exposed functions, so a component has no legitimate reason to call any other host.
 */
export const NETWORK_REQUEST_BLOCKED_RULE = 'network-request-blocked';

/** Every URL the core runtime libraries load from: each primary CDN URL and its fallbacks. */
export function CoreRuntimeNetworkUrls(libraries: readonly Pick<ExternalLibraryConfig, 'cdnUrl' | 'fallbackCdnUrls'>[]): string[] {
  return libraries.flatMap(lib => [lib.cdnUrl, ...(lib.fallbackCdnUrls ?? [])]).filter(url => url.length > 0);
}

/** Every script and stylesheet URL the registered component libraries load from. */
export function LibraryNetworkUrls(libraries: readonly Pick<MJComponentLibraryEntity, 'CDNUrl' | 'CDNCssUrl'>[]): string[] {
  return libraries.flatMap(lib => [
    ...(lib.CDNUrl ? [lib.CDNUrl] : []),
    ...(lib.CDNCssUrl ? lib.CDNCssUrl.split(',').map(url => url.trim()).filter(url => url.length > 0) : []),
  ]);
}

export interface ComponentExecutionResult {
  success: boolean;
  html: string;
  errors: Violation[];
  warnings: Violation[];
  console: { type: string; text: string }[];
  screenshot?: Buffer;
  executionTime: number;
  renderCount?: number;
  lintViolations?: Violation[];
  /**
   * Raw Babel sourcemaps keyed by component name. Populated when `debug: true`
   * (which enables Babel sourcemap generation in the compiler). Used by callers
   * to translate runtime stack frame line numbers back to original JSX positions.
   */
  sourceMaps?: Record<string, any>;
  /**
   * If true, the browser/page crashed during execution or cleanup.
   * This is an infrastructure issue, not a code issue.
   */
  browserCrash?: boolean;
  /**
   * Whether the component code executed successfully, independent of browser crashes.
   *
   * **Calculation**: No critical or high severity errors exist, EXCLUDING errors
   * with rule='browser-crash' (which are infrastructure issues, not code issues).
   * Medium, low, and warning severity errors do not affect this metric.
   *
   * **Usage**: Use this field to determine if the generated code is valid:
   * - If `codeExecutionSuccess=true`: the code works (don't regenerate)
   * - If `codeExecutionSuccess=false`: there are real code errors (regenerate)
   *
   * Note: The `success` field may be false due to browser crashes even when code is fine.
   * This field gives you the "did the code work?" answer directly.
   */
  codeExecutionSuccess?: boolean;

  /**
   * Every data call the component made, in the order the bridges served them.
   *
   * Empty when the component fetched nothing — itself a useful signal, and distinct from
   * a component whose calls all returned zero rows.
   */
  dataAccess?: DataAccessRecord[];

  /**
   * Requests the page made that the network allowlist refused, as origin + path (the query
   * string is dropped). Empty when nothing was blocked or the filter is off.
   */
  blockedNetworkRequests?: string[];

  /**
   * Requests the allowlisting proxy refused while this run was in progress, as distinct origin + path.
   * They bypassed request routing (a Speculation Rules prefetch, a WebRTC TURN connection), so
   * the page that made them is not known: another page running at the same time, or the
   * browser's own background traffic, can appear here too. They raise no warning.
   */
  proxyBlockedNetworkRequests?: string[];

  /**
   * Result of the axe-core accessibility audit when `accessibilityAudit` was requested.
   */
  accessibilityAudit?: AccessibilityAuditResult;
}

/**
 * ComponentRunner that uses the actual React runtime via Playwright UMD bundle
 */
export class ComponentRunner {
  // Critical warning patterns that should fail tests
  private static readonly CRITICAL_WARNING_PATTERNS = [
    /Maximum update depth exceeded/i,
    /Cannot update a component .* while rendering a different component/i,
    /Cannot update during an existing state transition/i,
    /Warning: setState.*unmounted component/i,
    /Warning: Can't perform a React state update on an unmounted component/i,
    /Encountered two children with the same key/i,
    /Error: Minified React error/i,
    /too many re-renders/i,
  ];

  // Note: This counts React.createElement calls, not component re-renders
  // Complex components with registry children (e.g. EntityDataGrid) can legitimately
  // create 15,000-21,000 elements. We use a raised hard ceiling plus rate-of-growth
  // detection to distinguish real infinite loops from large but finite renders.
  private static readonly MAX_RENDER_COUNT = 50000;


  // Browser/page crash patterns - these are infrastructure issues, not code errors
  private static readonly BROWSER_CRASH_PATTERNS = [
    'target page, context or browser has been closed',
    'target closed',
    'browser has been closed',
    'context has been closed',
    'connection closed',
    'protocol error',
    'browser closed unexpectedly'
  ];

  private static cachedRuntimeUmdBundle: string | null = null;
  private static cachedBabelBundle: string | null = null;
  private static cachedDisplaysDevBundle: string | null = null;
  private static cachedDisplaysProdBundle: string | null = null;
  private static cachedDisplaysCss: string | null = null;

  private readonly defaultTarget: ComponentTarget;
  private readonly defaultComponentLibraries?: MJComponentLibraryEntity[];

  constructor(
    private browserManager: BrowserManager,
    defaults?: { Target?: ComponentTarget; componentLibraries?: MJComponentLibraryEntity[] }
  ) {
    this.defaultTarget = defaults?.Target ?? 'displays';
    this.defaultComponentLibraries = defaults?.componentLibraries;
  }

  private static loadDisplaysBundleArtifacts(debug: boolean): { js: string; css: string; babel: string; runtime: string } {
    const distDir = resolve(_thisDir, '../../dist');
    if (debug) {
      if (ComponentRunner.cachedDisplaysDevBundle === null) {
        ComponentRunner.cachedDisplaysDevBundle = readFileSync(resolve(distDir, 'displays-runtime.dev.bundle.js'), 'utf-8');
      }
    } else if (ComponentRunner.cachedDisplaysProdBundle === null) {
      ComponentRunner.cachedDisplaysProdBundle = readFileSync(resolve(distDir, 'displays-runtime.prod.bundle.js'), 'utf-8');
    }
    if (ComponentRunner.cachedDisplaysCss === null) {
      ComponentRunner.cachedDisplaysCss = readFileSync(resolve(distDir, 'displays-runtime.css'), 'utf-8');
    }
    if (ComponentRunner.cachedBabelBundle === null) {
      const babelPath = _require.resolve('@babel/standalone/babel.min.js');
      ComponentRunner.cachedBabelBundle = readFileSync(babelPath, 'utf-8');
    }
    if (ComponentRunner.cachedRuntimeUmdBundle === null) {
      const runtimePath = _require.resolve('@memberjunction/react-runtime/dist/runtime.umd.js');
      ComponentRunner.cachedRuntimeUmdBundle = readFileSync(runtimePath, 'utf-8');
    }
    return {
      js: debug ? ComponentRunner.cachedDisplaysDevBundle! : ComponentRunner.cachedDisplaysProdBundle!,
      css: ComponentRunner.cachedDisplaysCss!,
      babel: ComponentRunner.cachedBabelBundle!,
      runtime: ComponentRunner.cachedRuntimeUmdBundle!,
    };
  }

  private static findDisallowedLegacyLanguage(spec: ComponentSpec | undefined, visited = new Set<ComponentSpec>()): { name: string; language: string } | null {
    if (!spec || visited.has(spec)) return null;
    visited.add(spec);
    const lang = ResolveTsxLanguageInfo(spec).language;
    if (lang !== 'jsx') {
      return { name: spec.name || 'Component', language: lang };
    }
    for (const dep of spec.dependencies ?? []) {
      const found = ComponentRunner.findDisallowedLegacyLanguage(dep, visited);
      if (found) return found;
    }
    return null;
  }

  /**
   * Check if an error message indicates a browser/page crash (infrastructure issue)
   */
  private static isBrowserCrashError(message: string): boolean {
    const lowerMessage = message.toLowerCase();
    return ComponentRunner.BROWSER_CRASH_PATTERNS.some(pattern =>
      lowerMessage.includes(pattern)
    );
  }

  /**
   * Occurrences of one JSX element-type error at which it stops being treated as noise and
   * fails the run.
   *
   * These errors can be spurious: a child component that resolves a moment late produces one
   * or two before settling, which is why they were once dropped entirely. But dropping them
   * has no limit. A component rendering an object where a component belongs throws one per
   * render, and runs have reached thousands in a single component while reporting success.
   * A handful is a race; a few dozen is a defect.
   */
  private static readonly JSX_ERROR_FAILURE_THRESHOLD = 25;

  /** Whether `e` is an "invalid JSX element type" or "undefined component" error. */
  private static isJSXElementError(e: Pick<CollectedRuntimeError, 'type' | 'rule'>): boolean {
    return e.type === 'invalid-element-type' || e.type === 'undefined-component' ||
      e.rule === 'invalid-jsx-element' || e.rule === 'undefined-jsx-component';
  }

  /** A JSX element-type error rare enough to be treated as a transient resolution miss. */
  private static isSuppressibleJSXError(e: CollectedRuntimeError): boolean {
    return ComponentRunner.isJSXElementError(e) && e.occurrences < ComponentRunner.JSX_ERROR_FAILURE_THRESHOLD;
  }

  /**
   * Folds an error from the second (post-async) collection into the first. Collection is
   * cumulative, so a JSX error seen again carries a higher count and a different message: it
   * replaces its earlier entry instead of being added beside it, and it counts toward the
   * run's errors once it reaches the threshold.
   */
  private static mergeAsyncRuntimeError(err: CollectedRuntimeError, errors: string[], collected: CollectedRuntimeError[]): void {
    if (!ComponentRunner.isJSXElementError(err)) {
      if (!errors.includes(err.message)) {
        errors.push(err.message);
        collected.push(err);
      }
      return;
    }
    const index = collected.findIndex(e => e.type === err.type && e.baseMessage === err.baseMessage);
    if (index >= 0) {
      const previousMessage = errors.indexOf(collected[index].message);
      if (previousMessage >= 0) errors.splice(previousMessage, 1);
      collected[index] = err;
    } else {
      collected.push(err);
    }
    if (!ComponentRunner.isSuppressibleJSXError(err)) errors.push(err.message);
  }

  /**
   * The reported violation for a collected runtime error. Most are critical. A JSX
   * element-type error is low below the threshold, so it stays visible without failing the
   * run, and high at or above it, which fails `codeExecutionSuccess`.
   */
  private static buildRuntimeErrorViolation(e: CollectedRuntimeError, debug: boolean): RuntimeErrorViolation {
    const isJSXError = ComponentRunner.isJSXElementError(e);
    const isFailingJSXError = isJSXError && !ComponentRunner.isSuppressibleJSXError(e);
    const severity: Violation['severity'] = !isJSXError ? 'critical' : isFailingJSXError ? 'high' : 'low';
    if (isJSXError && debug) {
      console.log(`📝 JSX element error (${e.occurrences}x, severity=${severity}):`, e.message);
    }
    return {
      message: isFailingJSXError
        ? `${e.message} — repeated ${e.occurrences} times, which indicates a genuinely invalid element type rather than a transient resolution miss`
        : e.message,
      severity,
      rule: e.rule || 'runtime-error',  // Use specific rule from collectRuntimeErrors
      line: 0,
      column: 0,
      source: e.source as Violation['source'],
      stack: e.stack,
      componentStack: e.componentStack,
    };
  }

  /**
   * One warning per distinct blocked request. The request may come from the component's own code
   * or from a library it loads (map tiles, web fonts, telemetry), so the message says both and
   * tells the reader how to tell them apart rather than calling the component defective.
   */
  private static buildBlockedRequestWarnings(blocked: string[]): Violation[] {
    return [...new Set(blocked)].map(url => ({
      message:
        `A request to ${url} was blocked by the test harness, which lets the page reach only the ` +
        `runtime and component-library CDNs. If the component's own code calls this host, change it ` +
        `to get data through the provided utilities. If the call comes from a library the component ` +
        `uses, the component is not at fault; the host can be allowed with allowedNetworkHosts.`,
      severity: 'medium' as const,
      rule: NETWORK_REQUEST_BLOCKED_RULE,
      line: 0,
      column: 0,
      source: 'test-harness' as const
    }));
  }

  /**
   * One warning per utility the component called that this harness was not given. They are
   * warnings rather than errors so they never fail the run or reach a fixer as a defect:
   * the call was not tested, and the component may well be correct.
   */
  private static buildUnavailableUtilityWarnings(unavailableUtilities: Set<string>): Violation[] {
    return [...unavailableUtilities].map(name => ({
      message:
        `${name} is not available in the test harness, so this call was not tested. ` +
        `This is a limit of the harness, not a defect in the component.`,
      severity: 'medium' as const,
      rule: SANDBOX_UTILITY_UNAVAILABLE_RULE,
      line: 0,
      column: 0,
      source: 'test-harness' as const
    }));
  }

  /**
   * Reclassify violations that are actually browser crashes.
   * Browser crashes should be marked as low severity with rule='browser-crash'
   * since they're infrastructure issues, not code errors.
   */
  private static reclassifyBrowserCrashErrors(violations: Violation[]): { violations: Violation[], hasBrowserCrash: boolean } {
    let hasBrowserCrash = false;

    const reclassified = violations.map(v => {
      // Only reclassify critical/high errors that match browser crash patterns
      if ((v.severity === 'critical' || v.severity === 'high') &&
          ComponentRunner.isBrowserCrashError(v.message)) {
        hasBrowserCrash = true;
        return {
          ...v,
          severity: 'low' as const,
          rule: 'browser-crash',
          source: 'test-harness' as const
        };
      }
      return v;
    });

    return { violations: reclassified, hasBrowserCrash };
  }

  /**
   * Lint component code before execution
   */
  async LintComponent(
    componentCode: string, 
    componentName: string,
    componentSpec?: any,
    isRootComponent?: boolean,
    contextUser?: UserInfo,
    options?: any
  ): Promise<{ violations: Violation[]; hasErrors: boolean }> {
    const effectiveOptions = {
      ...(options ?? {}),
      Target: options?.Target ?? this.defaultTarget,
    };
    const lintResult = await ComponentLinter.lintComponent(
      componentCode,
      componentName,
      componentSpec,
      isRootComponent,
      contextUser,
      false, // debugMode
      effectiveOptions
    );

    const hasErrors = lintResult.violations.some(v => v.severity === 'critical' || v.severity === 'high');

    return {
      violations: lintResult.violations,
      hasErrors
    };
  }

  /** @deprecated Use {@link LintComponent}. */
  async lintComponent(
    componentCode: string, 
    componentName: string,
    componentSpec?: any,
    isRootComponent?: boolean,
    contextUser?: UserInfo,
    options?: any
  ): Promise<{ violations: Violation[]; hasErrors: boolean }> {
    return this.LintComponent(componentCode, componentName, componentSpec, isRootComponent, contextUser, options);
  }

  async ExecuteComponent(options: ComponentExecutionOptions): Promise<ComponentExecutionResult> {
    const startTime = Date.now();
    const errors: string[] = [];
    const warnings: string[] = [];
    const consoleLogs: { type: string; text: string }[] = [];
    const dataErrors: string[] = []; // Track data access errors from RunView/RunQuery
    const unavailableUtilities = new Set<string>(); // Utilities the component called that this harness was not given
    const dataAccess: DataAccessRecord[] = []; // Track every data call: target, rows, cap state
    let renderCount = 0;
    
    const debug = options.debug !== false; // Default to true for debugging
    const globalTimeout = options.timeout || 30000; // Default 30 seconds total timeout
    const effectiveTarget: ComponentTarget = options.Target ?? this.defaultTarget;

    // Under Target: 'legacy', reject TSX/TS components immediately before launching/loading a page
    if (effectiveTarget === 'legacy') {
      const disallowed = ComponentRunner.findDisallowedLegacyLanguage(options.componentSpec);
      if (disallowed) {
        const violation: Violation = {
          rule: 'legacy-target-contract',
          severity: 'critical',
          line: 1,
          column: 0,
          message:
            `Component "${disallowed.name}" uses language "${disallowed.language}", which is not supported under Target "legacy" ` +
            `(MJ 6.2 contract supports JSX only). Omit "language" or set language: "jsx" and remove TypeScript syntax, ` +
            `or use Target: "displays" for MJ 6.3+.`,
          code: `language: "${disallowed.language}"`,
          source: 'test-harness',
        };
        return {
          success: false,
          codeExecutionSuccess: false,
          html: '',
          errors: [violation],
          warnings: [],
          console: [],
          executionTime: Date.now() - startTime,
          lintViolations: [violation],
        };
      }
    }
    
    if (debug) {
      console.log('\n🔍 === Component Execution Debug Mode ===');
      console.log('Component:', options.componentSpec.name);
      console.log('Target:', effectiveTarget);
      console.log('Props:', JSON.stringify(options.props || {}, null, 2));
    }

    // Get a fresh page for this test execution
    const page = await this.browserManager.getPage();
    const proxyBlockedBefore = this.browserManager.GetProxyBlockedRequests().length;
    
    // Set default timeout for all page operations (Recommendation #2)
    page.setDefaultTimeout(globalTimeout);

    // Load component metadata and libraries first (needed for library loading).
    // Allow pre-supplied componentLibraries or graceful empty fallback when running DB-less tests
    // with no external component libraries declared on the spec.
    const preSuppliedLibraries = options.componentLibraries ?? this.defaultComponentLibraries;
    let allLibraries: MJComponentLibraryEntity[];
    if (preSuppliedLibraries !== undefined) {
      allLibraries = preSuppliedLibraries;
    } else {
      try {
        await ComponentMetadataEngine.Instance.Config(false, options.contextUser);
        allLibraries = ComponentMetadataEngine.Instance.ComponentLibraries.map(c => c.GetAll()) as MJComponentLibraryEntity[];
      } catch (configError) {
        if (!options.componentSpec.libraries || options.componentSpec.libraries.length === 0) {
          allLibraries = [];
        } else {
          throw configError;
        }
      }
    }
    this.browserManager.AllowNetworkUrls(LibraryNetworkUrls(allLibraries));

    try {
      
      // Navigate to a blank page FIRST, then load runtime
      await page.goto('about:blank');
      
      // Set up the basic HTML structure (data-theme="light" enables --mj-* tokens in displays mode)
      await page.setContent(`
        <!DOCTYPE html>
        <html lang="en"${effectiveTarget === 'displays' ? ' data-theme="light"' : ''}>
        <head>
          <meta charset="utf-8">
          <title>React Component Test (V2)</title>
          <style>
            body { 
              margin: 0; 
              padding: 20px; 
              font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
            }
            #root { 
              min-height: 100vh;
              background-color: white;
              padding: 20px;
            }
          </style>
        </head>
        <body>
          <div id="root" data-testid="react-root"></div>
        </body>
        </html>
      `);

      // Always load runtime libraries after setting content
      // This ensures they persist in the current page context
      // NOTE: We only load core React/Babel (+ bundled primitives/displays in displays mode) here.
      // Component-specific external libraries are loaded by ComponentCompiler.
      await this.loadRuntimeLibraries(page, debug, effectiveTarget);
      
      // Verify the runtime is actually loaded
      const runtimeCheck = await page.evaluate(() => {
        return {
          hasMJRuntime: typeof (window as any).MJReactRuntime !== 'undefined',
          hasReact: typeof (window as any).React !== 'undefined',
          hasReactDOM: typeof (window as any).ReactDOM !== 'undefined',
          hasBabel: typeof (window as any).Babel !== 'undefined',
          mjRuntimeKeys: (window as any).MJReactRuntime ? Object.keys((window as any).MJReactRuntime) : []
        };
      });
      if (debug) {
        console.log('Runtime loaded successfully');
      }
      
      if (!runtimeCheck.hasMJRuntime) {
        throw new Error('Failed to inject MJReactRuntime into page context');
      }

      // NOTE: Error tracking setup moved to after library loading to avoid false positives
      // during library initialization (e.g., antd's UMD bundle setup)
      
      // Set up console logging
      this.setupConsoleLogging(page, consoleLogs, warnings);
      
      // Expose MJ utilities to the page
      await this.exposeMJUtilities(page, options, dataErrors, unavailableUtilities, dataAccess, debug, effectiveTarget);
      if (debug) {
        console.log('📤 NODE: About to call page.evaluate with:');
        console.log('  - spec.name:', options.componentSpec.name);
        console.log('  - spec.code length:', options.componentSpec.code?.length || 0);
        console.log('  - props:', JSON.stringify(options.props || {}, null, 2));
        
        // Show spec-specific libraries, not all available libraries
        if (options.componentSpec.libraries && options.componentSpec.libraries.length > 0) {
          console.log('  - spec requires libraries:', options.componentSpec.libraries.map(lib => ({
            name: lib.name,
            globalVariable: lib.globalVariable,
            version: lib.version
          })));
        } else {
          console.log('  - spec requires libraries: none');
        }
        
        // Total available libraries in metadata (for context only)
        console.log('  - total available libraries in metadata:', allLibraries?.length || 0);
      }

      // // Pre-resolve the spec for browser execution (convert registry components to embedded)
      // const resolvedSpec = await preResolveComponentSpec(options.componentSpec, options.contextUser);
      
      // if (debug) {
      //   console.log('📦 Pre-resolved spec for browser execution:', {
      //     original: { location: options.componentSpec.location, registry: options.componentSpec.registry },
      //     resolved: { location: resolvedSpec.location, registry: resolvedSpec.registry, hasCode: !!resolvedSpec.code }
      //   });
      // }

      // Execute the component using the real React runtime with timeout (Recommendation #1)
      const executionPromise = page.evaluate(async ({ spec, props, debug, componentLibraries, savedUserSettings, target }: { spec: any; props: any; debug: boolean; componentLibraries: any[]; savedUserSettings: Record<string, unknown>; target: ComponentTarget }) => {
        if (debug) {
          console.log('🎯 Starting component execution');
          console.log('📚 BROWSER: Component libraries available for loading:', componentLibraries?.length || 0);
        }
        
        // Declare renderCheckInterval at the top scope for cleanup
        let renderCheckInterval: any;
        const harnessWindow = window as Window & HarnessPageGlobals;

        // A failure the harness can name is thrown with that name, so the catch below can
        // report it under its own rule instead of the catch-all 'execution-error'.
        // HarnessSetupError: the page itself is not ready, so the component never ran.
        // ComponentLoadError: the component compiled but did not yield a usable root.
        const namedError = (name: 'HarnessSetupError' | 'ComponentLoadError', message: string): Error => {
          const error = new Error(message);
          error.name = name;
          return error;
        };

        try {
          // Access the real runtime classes
          const MJRuntime = (window as any).MJReactRuntime;
          if (!MJRuntime) {
            throw namedError('HarnessSetupError', 'React runtime not loaded');
          }

          const {
            ComponentCompiler,
            ComponentRegistry,
            ComponentHierarchyRegistrar,
            ComponentManager,
            SetupStyles,
            ApplyStyleOverrides
          } = MJRuntime;

          if (debug) {
            console.log('🚀 Starting component execution with real runtime');
            console.log('Available runtime classes:', Object.keys(MJRuntime));
            
            // Check if LibraryLoader and LibraryRegistry are available
            if (MJRuntime.LibraryLoader) {
              console.log('✅ LibraryLoader is available in MJRuntime');
            } else {
              console.log('❌ LibraryLoader is NOT available in MJRuntime');
            }
            if (MJRuntime.LibraryRegistry) {
              console.log('✅ LibraryRegistry is available in MJRuntime');
            } else {
              console.log('❌ LibraryRegistry is NOT available in MJRuntime');
            }
          }

          // Initialize LibraryRegistry if needed
          // Note: In test environment, we may not have full database access
          // so libraries are handled by the runtime internally

          // Create runtime context
          // Note: Component libraries are loaded by the ComponentCompiler itself
          // via loadRequiredLibraries, so we don't need to pass them here
          
          // Diagnostic: Check if React is available before creating context
          if (!(window as any).React) {
            console.error('🔴 CRITICAL: React is NULL when creating runtimeContext!');
            console.error('Window keys:', Object.keys(window).filter(k => k.toLowerCase().includes('react')));
            throw namedError('HarnessSetupError', 'React is not available in window context');
          }
          
          if (debug) {
            console.log('✅ React is available:', typeof (window as any).React);
            console.log('✅ React hooks check:', {
              useState: typeof (window as any).React?.useState,
              useEffect: typeof (window as any).React?.useEffect,
              useRef: typeof (window as any).React?.useRef,
              useMemo: typeof (window as any).React?.useMemo
            });
          }
          
          const runtimeContext = {
            React: (window as any).React,
            ReactDOM: (window as any).ReactDOM,
            libraries: {} // Libraries are loaded internally by the compiler
          };

          // Create instances with debug mode to see library loading
          const compiler = new ComponentCompiler({ debug: debug });
          compiler.setBabelInstance((window as any).Babel);
          
          // IMPORTANT: Configure the LibraryRegistry in the browser context
          // This is needed for the compiler to know about approved libraries
          if ((window as any).MJReactRuntime && (window as any).MJReactRuntime.LibraryRegistry) {
            const { LibraryRegistry, LibraryLoader } = (window as any).MJReactRuntime;
            
            // Enable progressive delay for library initialization in test harness
            if (LibraryLoader) {
              LibraryLoader.enableProgressiveDelay = true;
              if (debug) {
                console.log('⚙️ Enabled progressive delay for library initialization');
              }
            }
            
            // Configure the registry with the component libraries
            // Note: LibraryRegistry.Config expects MJComponentLibraryEntity[]
            await LibraryRegistry.Config(false, componentLibraries || []);
            if (debug) {
              console.log('⚙️ Configured LibraryRegistry with', componentLibraries?.length || 0, 'libraries');
            }
          }

          const registry = new ComponentRegistry();
          
          // NEW: Use ComponentManager instead of ComponentHierarchyRegistrar
          const manager = new ComponentManager(
            compiler,
            registry,
            runtimeContext,
            { debug: true, enableUsageTracking: false } // Force debug on for better diagnostics
          );

          // Use the utilities we already created with mock metadata
          // Don't call createRuntimeUtilities() as it tries to create new Metadata() which fails
          const utilities = (window as any).__mjUtilities;
          if (!utilities) {
            throw namedError('HarnessSetupError', 'Utilities not found - exposeMJUtilities may have failed');
          }
          
          // The test harness renders components in isolation without the MJExplorer
          // chrome, so there are no `--mj-*` theme tokens on the page to bridge from.
          // Use the base defaults (SetupStyles) for deterministic, theme-independent
          // tests; SetupStyles now includes the full contract (primaryActive, link/
          // linkHover, chartPalette, sequentialScale, divergingScale) so bridged
          // fields still resolve here.
          //
          // Explicitly user-requested colors ARE applied on top, so generation-time
          // screenshots (and the visual judge reading them) show what the user asked
          // for rather than the stock palette.
          const styles = ApplyStyleOverrides(SetupStyles(), spec?.styleOverrides);

          if (debug) {
            console.log('📦 Registering component hierarchy...');
          }

          // CRITICAL: Ensure spec.libraries have globalVariable set from componentLibraries
          // The spec might not have globalVariable, but we need it for the runtime to work
          if (spec.libraries && componentLibraries) {
            for (const specLib of spec.libraries) {
              // Skip if library entry is invalid
              if (!specLib || !specLib.name) {
                if (debug) {
                  console.warn('  ⚠️ Skipping invalid library entry (missing name):', specLib);
                }
                continue;
              }
              
              if (!specLib.globalVariable) {
                const libDef = componentLibraries.find(l => 
                  l && l.Name && l.Name.toLowerCase() === specLib.name.toLowerCase()
                );
                if (libDef && libDef.GlobalVariable) {
                  specLib.globalVariable = libDef.GlobalVariable;
                  if (debug) {
                    console.log(`  📝 Enhanced spec library ${specLib.name} with globalVariable: ${libDef.GlobalVariable}`);
                  }
                }
              }
            }
            
            if (debug) {
              console.log('🔍 Spec libraries after enhancement:', spec.libraries.map((l: any) => ({
                name: l.name,
                globalVariable: l.globalVariable
              })));
            }
          }
          
          // Register the component hierarchy with error capture
          // IMPORTANT: Pass component libraries for library loading to work
          if (debug) {
            console.log('📚 Registering component with', componentLibraries?.length || 0, 'libraries');
            if (componentLibraries?.length > 0) {
              console.log('  Passing libraries to registrar:', componentLibraries.slice(0, 2).map((l: any) => l.Name));
            }
          }
          
          let registrationResult;
          let loadResult: any; // Declare loadResult in outer scope
          try {
            if (debug) {
              console.log('📋 [BROWSER] Spec before loadHierarchy:', {
                name: spec.name,
                location: spec.location,
                registry: spec.registry,
                hasCode: !!spec.code,
                codeLength: spec.code?.length,
                libraries: spec.libraries,
                dependencies: spec.dependencies?.map((d: any) => ({ 
                  name: d.name, 
                  location: d.location,
                  hasCode: !!d.code
                }))
              });
            }
            
            // NEW: Use ComponentManager.loadHierarchy instead of registrar.registerHierarchy
            // Note: In browser context, we don't have access to contextUser or database
            // This is fine for embedded components which are self-contained
            loadResult = await manager.loadHierarchy(spec, {
              contextUser: undefined, // No user context in browser
              defaultNamespace: 'Global',
              defaultVersion: 'v1',
              returnType: 'both',
              resolutionMode: 'embed',  // Convert to embedded format for browser execution
              allLibraries: componentLibraries || []  // Pass libraries for compiler
            });
            
            if (debug) {
              console.log('📋 [BROWSER] LoadHierarchy result:', {
                success: loadResult.success,
                rootComponent: !!loadResult.rootComponent,
                resolvedSpec: loadResult.resolvedSpec ? {
                  name: loadResult.resolvedSpec.name,
                  location: loadResult.resolvedSpec.location,
                  registry: loadResult.resolvedSpec.registry,
                  libraries: loadResult.resolvedSpec.libraries,
                  hasCode: !!loadResult.resolvedSpec.code
                } : null,
                loadedComponents: loadResult.loadedComponents,
                errors: loadResult.errors
              });
            }
            
            // Convert to old format for compatibility
            registrationResult = {
              success: loadResult.success,
              registeredComponents: loadResult.loadedComponents,
              errors: loadResult.errors.map((e: any) => ({ componentName: e.componentName || '', error: e.message, phase: e.phase })),
              warnings: [],
              resolvedSpec: loadResult.resolvedSpec
            };

            // Stash each compiled component's sourcemap so the Node-side error
            // formatter can translate runtime stack frames back to original JSX lines.
            (window as any).__testHarnessSourceMaps = (window as any).__testHarnessSourceMaps || {};
            if (loadResult.loadedComponents) {
              for (const c of loadResult.loadedComponents) {
                if (c?.name && c?.sourceMap) {
                  (window as any).__testHarnessSourceMaps[c.name] = c.sourceMap;
                }
              }
            }
          } catch (registrationError: any) {
            // Capture the actual error before it gets obscured
            console.error('🔴 Component registration error:', registrationError);
            (window as any).__testHarnessRuntimeErrors = (window as any).__testHarnessRuntimeErrors || [];
            (window as any).__testHarnessRuntimeErrors.push({
              message: `Component registration failed: ${registrationError.message || registrationError}`,
              stack: registrationError.stack,
              type: 'registration-error',
              phase: 'component-compilation',
              source: 'runtime-wrapper'
            });
            (window as any).__testHarnessTestFailed = true;
            // Don't re-throw - let execution continue to collect this error properly
            // Return a failure result so the Promise resolves properly
            return {
              success: false,
              error: `Component registration failed: ${registrationError.message || registrationError}`,
              componentCount: 0
            };
          }
          
          if (debug && !registrationResult.success) {
            console.log('❌ Registration failed:', registrationResult.errors);
          }

          if (!registrationResult.success) {
            // One entry per failed component, naming it and the phase that failed, so
            // unrelated failures are reported (and grouped by consumers) separately.
            const failures: ComponentLoadFailure[] = registrationResult.errors;
            harnessWindow.__testHarnessRuntimeErrors = harnessWindow.__testHarnessRuntimeErrors || [];
            for (const failure of failures) {
              const who = failure.componentName ? `Component "${failure.componentName}"` : 'A component';
              harnessWindow.__testHarnessRuntimeErrors.push({
                message: `${who} failed during ${failure.phase || 'registration'}: ${failure.error || 'no error message was reported'}`,
                type: 'registration-error',
                phase: failure.phase,
                source: 'runtime-wrapper'
              });
            }
            harnessWindow.__testHarnessTestFailed = true;
            return {
              success: false,
              error: `Component registration failed for ${failures.length} component(s)`,
              componentCount: 0
            };
          }

          if (debug) {
            console.log('📝 Registered components:', registrationResult.registeredComponents);
            // Note: ComponentRegistry doesn't expose internal components Map directly
            // We can see what was registered through the registrationResult
          }

          // NEW: With ComponentManager, we already have the components from loadResult
          if (!loadResult) {
            throw namedError('ComponentLoadError', 'Component loading failed - no result returned');
          }
          
          const RootComponentObject = loadResult.rootComponent;
          if (!RootComponentObject) {
            // Enhanced error message with debugging info
            console.error('Failed to load component:', spec.name);
            console.error('Load errors:', loadResult.errors);
            throw namedError('ComponentLoadError', `Root component "${spec.name}" was not loaded`);
          }
          
          // Extract the React component from the ComponentObject
          const RootComponent = RootComponentObject.component;
          if (!RootComponent || typeof RootComponent !== 'function') {
            throw namedError('ComponentLoadError', `Component "${spec.name}" does not contain a valid React component`);
          }

          // Get all loaded components from the result
          // ComponentManager now returns unwrapped components directly
          const components: Record<string, any> = loadResult.components || {};
          
          if (debug) {
            console.log('📚 Registered components for dependencies:', Object.keys(components));
            console.log('📋 Component spec dependencies:', spec.dependencies?.map((d: ComponentSpec) => d.name) || []);
            
            // Check what libraries are actually available in global scope
            console.log('🌍 [BROWSER] Global library check after loading:', {
              ApexCharts: typeof (window as any).ApexCharts,
              antd: typeof (window as any).antd,
              React: typeof (window as any).React,
              ReactDOM: typeof (window as any).ReactDOM,
              windowKeys: Object.keys(window).filter(k => 
                k.toLowerCase().includes('apex') || 
                k.toLowerCase().includes('antd') ||
                k === 'ApexCharts' ||
                k === 'antd'
              )
            });
            
            // If libraries were supposed to be loaded, check their actual presence
            if (spec.libraries && spec.libraries.length > 0) {
              console.log('🔍 [BROWSER] Checking required libraries:');
              for (const lib of spec.libraries) {
                const globalVar = lib.globalVariable;
                const exists = !!(window as any)[globalVar];
                const type = typeof (window as any)[globalVar];
                console.log(`  - ${lib.name} (${globalVar}): ${exists ? `✅ Present (${type})` : '❌ Missing'}`);
              }
            }
          }
          
          // Note: Library components are now handled by the runtime's compiler
          // which loads them into the appropriate context/closure

          // NOW set up enhanced error tracking - AFTER libraries are loaded
          // This avoids false positives from library initialization code (e.g., antd)
          if (!(window as any).__testHarnessErrorTrackingSetup) {
            (window as any).__testHarnessErrorTrackingSetup = true;
            
            // Initialize error tracking arrays if not already done
            (window as any).__testHarnessRuntimeErrors = (window as any).__testHarnessRuntimeErrors || [];
            (window as any).__testHarnessConsoleErrors = (window as any).__testHarnessConsoleErrors || [];
            (window as any).__testHarnessConsoleWarnings = (window as any).__testHarnessConsoleWarnings || [];
            (window as any).__testHarnessTestFailed = (window as any).__testHarnessTestFailed || false;
            (window as any).__testHarnessRenderCount = (window as any).__testHarnessRenderCount || 0;

            // Wrap React.createElement to detect invalid element types
            const originalCreateElement = (window as any).React?.createElement;
            // React.memo, forwardRef, lazy and context providers/consumers are objects tagged
            // with one of these symbols, and are valid element types. Library components are
            // often built this way, so treating every object as invalid flagged working code.
            const reactComponentObjectTags = new Set(
              ['react.memo', 'react.forward_ref', 'react.lazy', 'react.provider', 'react.context', 'react.consumer']
                .map(tag => Symbol.for(tag))
            );
            if (originalCreateElement) {
              (window as any).React.createElement = function(type: any, props: any, ...children: any[]) {
                (window as any).__testHarnessRenderCount++;
                
                // Enhanced error detection for invalid element types
                if (type !== null && type !== undefined) {
                  const typeOf = typeof type;
                  
                  // Check for the common "object instead of component" error
                  if (typeOf === 'object' && !(window as any).React.isValidElement(type) &&
                      !reactComponentObjectTags.has(type.$$typeof)) {
                    // Try to get a meaningful name for the object
                    let objectInfo = 'unknown object';
                    try {
                      if (type.constructor && type.constructor.name) {
                        objectInfo = type.constructor.name;
                      } else if (type.name) {
                        objectInfo = type.name;
                      } else {
                        // Try to show what properties it has
                        const keys = Object.keys(type).slice(0, 5);
                        if (keys.length > 0) {
                          objectInfo = `object with properties: ${keys.join(', ')}`;
                        }
                      }
                    } catch (e) {
                      // Ignore errors in trying to get object info
                    }
                    
                    // Generate helpful error message
                    const errorMsg = [
                      `Invalid JSX element type: React received an object (${objectInfo}) instead of a React component function.`,
                      '',
                      'This often occurs when JSX elements or React.createElement receive an object instead of a valid component function.',
                      '',
                      'Inspect all instances where you are using JSX elements that come from libraries or components to ensure they are properly referenced.',
                      '',
                      'The exact fix depends on the specific library or component structure.'
                    ].join('\\n');
                    
                    // Log to both console and error tracking
                    console.error('🔴 Invalid JSX Element Type Detected:', errorMsg);
                    
                    // Store the error for later collection
                    (window as any).__testHarnessRuntimeErrors.push({
                      message: errorMsg,
                      type: 'invalid-element-type',
                      phase: 'createElement',
                      source: 'enhanced-detection',
                      elementInfo: objectInfo
                    });
                    
                    // Still try to call the original to get React's error too
                    // This will provide the component stack trace
                  }
                } else if (type === undefined) {
                  // Undefined component - likely a failed destructure or missing import
                  const errorMsg = [
                    'Invalid JSX element type: component is undefined.',
                    '',
                    'This occurs when a JSX element references a component that is undefined at runtime.',
                    '',
                    'Inspect how this component is being accessed - it may not exist in the expected location or may have a different name.',
                    '',
                    'Check that the component exists in your dependencies or libraries and is properly referenced.'
                  ].join('\\n');
                  
                  console.error('🔴 Undefined JSX Component:', errorMsg);
                  
                  (window as any).__testHarnessRuntimeErrors.push({
                    message: errorMsg,
                    type: 'undefined-component',
                    phase: 'createElement',
                    source: 'enhanced-detection'
                  });
                }
                
                // Call original createElement
                return originalCreateElement.apply(this, [type, props, ...children]);
              };
            }
          }

          // Render the component
          const rootElement = document.getElementById('root');
          if (!rootElement) {
            throw new Error('Root element not found');
          }

          const root = (window as any).ReactDOM.createRoot(rootElement);
          
          // Set up render count protection with rate-of-growth detection.
          // Counts createElement calls, not re-renders.
          // Strategy:
          //   - Hard ceiling (50,000) triggers immediate failure at any time
          //   - After a 3-second settling period, rapid sustained growth
          //     (>1000 new calls per 100ms) combined with a moderate count (>15,000)
          //     is flagged as a render loop. This avoids false positives for
          //     large-but-finite components like EntityDataGrid (15k-21k elements).
          const HARD_CEILING = 50000;          // must match ComponentRunner.MAX_RENDER_COUNT
          const RATE_THRESHOLD = 1000;        // new calls per 100ms that indicate a loop
          const RATE_COUNT_FLOOR = 15000;     // min count before rate detection kicks in
          const SETTLING_CHECKS = 30;         // 30 × 100ms = 3 seconds settling period
          let previousCount = 0;
          let checkIndex = 0;

          if (typeof window !== 'undefined') {
            renderCheckInterval = setInterval(() => {
              const currentRenderCount = (window as any).__testHarnessRenderCount || 0;
              const delta = currentRenderCount - previousCount;
              previousCount = currentRenderCount;
              checkIndex++;

              // Hard ceiling — always enforced
              const exceededHardCeiling = currentRenderCount > HARD_CEILING;

              // Rate-of-growth — only after settling period
              const exceededRate = checkIndex > SETTLING_CHECKS &&
                                   delta > RATE_THRESHOLD &&
                                   currentRenderCount > RATE_COUNT_FLOOR;

              if (exceededHardCeiling || exceededRate) {
                clearInterval(renderCheckInterval);
                const reason = exceededHardCeiling
                  ? `exceeded hard ceiling of ${HARD_CEILING}`
                  : `sustained rapid growth (${delta} calls/100ms after ${checkIndex * 100}ms)`;
                const msg = `Likely infinite render loop: ${currentRenderCount} createElement calls (${reason})`;

                // Mark test as failed due to excessive renders
                (window as any).__testHarnessTestFailed = true;
                (window as any).__testHarnessRuntimeErrors = (window as any).__testHarnessRuntimeErrors || [];
                (window as any).__testHarnessRuntimeErrors.push({
                  message: msg,
                  type: 'render-loop',
                  source: 'test-harness'
                });
                // Try to unmount to stop the madness
                try {
                  root.unmount();
                } catch (e) {
                  console.error('Failed to unmount after render loop:', e);
                }
                throw new Error(msg);
              }
            }, 100); // Check every 100ms
          }
          
          // Per-user settings: seed from the caller-supplied snapshot and let the
          // component's onSaveUserSettings callback mutate it in place, mirroring
          // the production host's persist behavior so tests can inspect prefs.
          const userSettingsState: Record<string, unknown> = { ...(savedUserSettings || {}) };

          const baseCallbacks: Record<string, unknown> = {
            OpenEntityRecord: (entityName: string, key: any) => {
              console.log('[Test Harness] OpenEntityRecord called:', { entityName, key });
            },
            RegisterMethod: (methodName: string, handler: any) => {
              console.log('[Test Harness] RegisterMethod called:', { methodName });
              // In test harness, we just log but don't actually register
            },
            CreateSimpleNotification: (message: string, style: "none" | "success" | "error" | "warning" | "info", hideAfter?: number) => {
              console.log('[Test Harness] CreateSimpleNotification called:', { message, style, hideAfter });
              // In test harness, we just log but don't display actual notifications
            }
          };
          if (target === 'displays') {
            baseCallbacks['OpenUserView'] = (viewOpts: unknown) => {
              console.log('[Test Harness] OpenUserView called:', viewOpts);
            };
          }

          // Build complete props (exact 6.2 surface under 'legacy'; adds host primitives + displays under 'displays')
          const componentProps: Record<string, unknown> = {
            ...props,
            utilities,
            styles,
            components,
            savedUserSettings: userSettingsState,
            onSaveUserSettings: (settings: any) => {
              // Merge (don't replace) in place, keeping the same reference —
              // mirrors the production host (applyUserSettingsUpdate in
              // @memberjunction/react-runtime, inlined here because this code
              // runs inside page.evaluate): a delta-only payload must not wipe
              // other preferences; an explicit null/undefined value removes the key.
              Object.entries((settings as Record<string, unknown>) || {}).forEach(([k, v]) => {
                if (v === null || v === undefined) {
                  delete userSettingsState[k];
                } else {
                  userSettingsState[k] = v;
                }
              });
              if (debug) {
                console.log('User settings saved:', settings);
              }
            },
            callbacks: baseCallbacks,
          };
          if (target === 'displays') {
            const primitivesRegistry = (window as any).__mjPrimitivesRegistry;
            const pureWidgets = (window as any).__mjPureDisplayWidgets;
            if (primitivesRegistry) {
              componentProps['primitives'] = primitivesRegistry;
            }
            if (pureWidgets && typeof MJRuntime.CreateMJDisplayRegistry === 'function') {
              componentProps['displays'] = MJRuntime.CreateMJDisplayRegistry((window as any).React, pureWidgets);
            }
          }

          if (debug) {
            console.log('🎨 Rendering component with props:', Object.keys(componentProps));
          }

          // Create error boundary wrapper
          const ErrorBoundary = class extends (window as any).React.Component {
            constructor(props: any) {
              super(props);
              this.state = { hasError: false, error: null };
            }
            
            // React reads this static into a local and calls it UNBOUND
            // (`var f = fiber.type.getDerivedStateFromError; f(error)`), so a stub
            // that forwards through `this` throws before the capture below can run —
            // the harness would then miss the user component's error entirely.
            static getDerivedStateFromError(error: any) {
              // Capture the actual error message IMMEDIATELY
              (window as any).__testHarnessRuntimeErrors = (window as any).__testHarnessRuntimeErrors || [];
              
              // Check if this is a minified React error
              const errorMessage = error.message || error.toString();
              let enhancedMessage = errorMessage;
              
              if (errorMessage.includes('Minified React error')) {
                // Extract error number if present
                const match = errorMessage.match(/#(\d+)/);
                if (match) {
                  enhancedMessage = `React Error #${match[1]} - Visit https://react.dev/errors/${match[1]} for details. ${errorMessage}`;
                }
              }
              
              (window as any).__testHarnessRuntimeErrors.push({
                message: enhancedMessage,
                stack: error.stack,
                type: 'react-render-error',
                phase: 'component-render',
                source: 'user-component'  // This is the actual error from user's component
              });
              (window as any).__testHarnessTestFailed = true;
              return { hasError: true, error };
            }
            
            componentDidCatch(error: any, errorInfo: any) {
              // Don't log here - it creates duplicate messages
              // Just update the last error with component stack info
              const errors = (window as any).__testHarnessRuntimeErrors || [];
              if (errors.length > 0) {
                const lastError = errors[errors.length - 1];
                if (lastError.type === 'react-render-error') {
                  lastError.componentStack = errorInfo.componentStack;
                }
              }
            }
            
            render() {
              if (this.state.hasError) {
                // DON'T re-throw - this causes "Script error"
                // Instead, render a simple error indicator
                return null; // Don't render anything - the error is already captured
              }
              return this.props.children;
            }
          };

          // Render with error boundary
          root.render(
            (window as any).React.createElement(
              ErrorBoundary,
              null,
              (window as any).React.createElement(RootComponent, componentProps)
            )
          );

          // Clear the render check interval since we succeeded
          if (renderCheckInterval) {
            clearInterval(renderCheckInterval);
          }
          
          if (debug) {
            console.log('✅ Component rendered successfully');
          }

          return {
            success: true,
            componentCount: registrationResult.registeredComponents.length
          };

        } catch (error: any) {
          // Clean up render check interval if it exists
          if (typeof renderCheckInterval !== 'undefined' && renderCheckInterval) {
            clearInterval(renderCheckInterval);
          }
          
          console.error('🔴 BROWSER: Component execution failed:', error);
          console.error('🔴 BROWSER: Error stack:', error.stack);
          console.error('🔴 BROWSER: Error type:', typeof error);
          console.error('🔴 BROWSER: Error stringified:', JSON.stringify(error, null, 2));
          
          const isSetupError = error?.name === 'HarnessSetupError';
          const isLoadError = error?.name === 'ComponentLoadError';
          harnessWindow.__testHarnessRuntimeErrors = harnessWindow.__testHarnessRuntimeErrors || [];
          harnessWindow.__testHarnessRuntimeErrors.push({
            message: error.message || String(error),
            stack: error.stack,
            type: isSetupError ? 'harness-setup-error' : isLoadError ? 'component-load-error' : 'execution-error',
            source: isSetupError ? 'test-harness' : 'runtime-wrapper'
          });
          harnessWindow.__testHarnessTestFailed = true;
          
          return {
            success: false,
            error: error.message || String(error)
          };
        }
      }, {
        spec: options.componentSpec,
        props: options.props,
        debug,
        componentLibraries: allLibraries || [],
        savedUserSettings: options.savedUserSettings || {},
        target: effectiveTarget,
      }) as Promise<{ success: boolean; error?: string; componentCount?: number }>;
      
      // Create timeout promise (Recommendation #1)
      const timeoutPromise = new Promise<{ success: boolean; error?: string; componentCount?: number }>((_, reject) => 
        setTimeout(() => reject(new Error(`Component execution timeout after ${globalTimeout}ms`)), globalTimeout)
      );
      
      // Race between execution and timeout
      let executionResult: { success: boolean; error?: string; componentCount?: number };
      let hasTimeout = false;
      try {
        executionResult = await Promise.race([executionPromise, timeoutPromise]);
      } catch (timeoutError) {
        // Handle timeout gracefully
        hasTimeout = true;
        errors.push(`Component execution timed out after ${globalTimeout}ms`);
        executionResult = { 
          success: false, 
          error: timeoutError instanceof Error ? timeoutError.message : 'Execution timeout' 
        };
      }

      // Ensure executionResult has proper shape
      if (!executionResult) {
        executionResult = {
          success: false,
          error: 'Component execution returned no result'
        };
        errors.push('Component execution failed to return a result');
      } else if (!executionResult.success && executionResult.error) {
        // Add the execution error if it hasn't been captured elsewhere
        const errorMsg = `Component execution failed: ${executionResult.error}`;
        if (!errors.some(e => e.includes(executionResult.error!))) {
          errors.push(errorMsg);
        }
      }
      
      if (debug) {
        console.log('Execution result:', executionResult);
      }

      // If we hit a timeout, skip all remaining page operations - the browser may be unresponsive
      // Return early with the timeout error to avoid "Target page closed" crashes
      if (hasTimeout) {
        console.log('⚠️ Timeout detected - skipping remaining page operations');

        // Build timeout-specific violation
        const timeoutViolation: Violation = {
          message: `Component execution timed out after ${globalTimeout}ms. This usually indicates an infinite render loop.`,
          severity: 'critical' as const,
          rule: 'timeout',
          line: 0,
          column: 0,
          source: 'test-harness' as const
        };

        return {
          success: false,
          errors: [timeoutViolation],
          warnings: [],
          console: [],
          html: '<html><body><!-- Timeout - no content captured --></body></html>',
          screenshot: Buffer.from(''),
          renderCount: 0,
          executionTime: Date.now() - startTime
        };
      }

      // Wait for render completion
      const renderWaitTime = options.renderWaitTime || 500;
      await page.waitForTimeout(renderWaitTime);

      // Get render count
      renderCount = await page.evaluate(() => (window as any).__testHarnessRenderCount || 0);

      // Collect all errors with source information
      const runtimeErrorsWithSource = await this.collectRuntimeErrors(page);
      // Low-volume JSX element-type errors stay out of the error count (see JSX_ERROR_FAILURE_THRESHOLD)
      errors.push(...runtimeErrorsWithSource
        .filter(e => !ComponentRunner.isSuppressibleJSXError(e))
        .map(e => e.message)); // Extract messages for backward compat

      // Collect warnings (separate from errors)
      const collectedWarnings = await this.collectWarnings(page);
      warnings.push(...collectedWarnings);

      // Capture async errors
      const asyncWaitTime = options.asyncErrorWaitTime || 1000;
      await page.waitForTimeout(asyncWaitTime);
      
      const asyncErrors = await this.collectRuntimeErrors(page);
      asyncErrors.forEach(err => ComponentRunner.mergeAsyncRuntimeError(err, errors, runtimeErrorsWithSource));
      
      // Also check for new warnings
      const asyncWarnings = await this.collectWarnings(page);
      asyncWarnings.forEach(warn => {
        if (!warnings.includes(warn)) {
          warnings.push(warn);
        }
      });

      // Wait for all data calls (RunView, RunViews, RunQuery) to complete before
      // capturing the screenshot. Uses a debounced idle check: pending must be 0
      // for `stabilizationMs` to handle cascading calls (e.g., load claims →
      // extract IDs → load policies). Falls back to timeout if data never settles.
      if (options.waitForDataIdle) {
        const stabilizationMs = options.dataIdleStabilizationMs ?? 750;
        const timeoutMs = options.dataIdleTimeoutMs ?? 15000;

        try {
          await page.waitForFunction(
            (stabMs: number) => {
              const w = window as any;
              const pending: number = w.__testHarnessDataPending || 0;
              const lastCompleted: number = w.__testHarnessDataLastCompletedAt || 0;
              const callCount: number = w.__testHarnessDataCallCount || 0;
              // No data calls made — nothing to wait for
              if (callCount === 0) return true;
              // Still have calls in flight
              if (pending > 0) return false;
              // All calls done — wait for stabilization window
              return (Date.now() - lastCompleted) >= stabMs;
            },
            stabilizationMs,
            { timeout: timeoutMs }
          );

          // Give React one more render cycle to process the final setState
          await page.waitForTimeout(500);
        } catch {
          // Timeout — data never settled. Take the screenshot anyway.
        }
      }

      // Get the rendered HTML with size protection
      // Node.js has a maximum string length of ~536MB (0x1fffffe8 characters)
      // If content is too large, it will crash the process with ERR_STRING_TOO_LONG
      let html: string;
      let screenshot: Buffer;

      try {
        // Backstop only — the row ceilings on the data bridges (see DataCapOptions) stop a
        // runaway result set before it reaches the DOM. Deliberately far below Node's ~536MB
        // string limit: the harness shares a heap with the host process, so by the time a
        // page serializes to tens of megabytes the run is pathological whether or not the
        // string itself fits.
        const maxSafeSize = 25 * 1024 * 1024; // 25MB

        // Measure and slice IN THE PAGE. `page.content()` materialises the entire document
        // as a Node string first, so the ceiling below used to be enforced only after the
        // allocation it exists to prevent — and beyond Node's string limit the transfer
        // throws before any check can run. Extracting a bounded slice keeps this side
        // bounded by the cap no matter how large the document is; the true length still
        // crosses, so an oversized render is just as visible in the error.
        const extracted: { length: number; html: string } = await page.evaluate((limit: number) => {
          const full = document.documentElement.outerHTML;
          return { length: full.length, html: full.length > limit ? full.slice(0, limit) : full };
        }, maxSafeSize);

        html = extracted.html;

        if (extracted.length > maxSafeSize) {
          console.warn(`⚠️ HTML content is very large (${Math.round(extracted.length / 1024 / 1024)}MB). Truncating to prevent crashes.`);
          html += '\n<!-- TRUNCATED: Content exceeded safe size limit -->';
          errors.push(`HTML content too large (${Math.round(extracted.length / 1024 / 1024)}MB). This may indicate excessive data or a render issue.`);
        }
      } catch (error: unknown) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        if (errorMsg.includes('string longer than') || errorMsg.includes('ERR_STRING_TOO_LONG')) {
          console.error('❌ HTML content exceeds Node.js maximum string length. Cannot capture page content.');
          html = '<html><body><!-- ERROR: Content too large to capture (exceeds Node.js string limit) --></body></html>';
          errors.push('HTML content exceeds maximum size (>536MB). Component may be rendering too much data.');
        } else {
          console.error('❌ Failed to capture HTML content:', errorMsg);
          html = '<html><body><!-- ERROR: Failed to capture content --></body></html>';
          errors.push(`Failed to capture HTML: ${errorMsg}`);
        }
      }

      // Take screenshot with size protection. fullPage:true captures the entire
      // scrollable content instead of just the viewport — required for tall
      // components (dashboards, long forms) where the viewport cuts off content.
      try {
        screenshot = await page.screenshot({ fullPage: options.fullPageScreenshot === true });

        // Check screenshot size (should be reasonable)
        const screenshotSize = screenshot.length;
        const maxScreenshotSize = 50 * 1024 * 1024; // 50MB

        if (screenshotSize > maxScreenshotSize) {
          console.warn(`⚠️ Screenshot is very large (${Math.round(screenshotSize / 1024 / 1024)}MB). This is unusual.`);
          // Keep the screenshot but add a warning
          warnings.push(`Screenshot size is unusually large (${Math.round(screenshotSize / 1024 / 1024)}MB).`);
        }
      } catch (error: unknown) {
        const errorMsg = error instanceof Error ? error.message : String(error);
        console.error('❌ Failed to capture screenshot:', errorMsg);
        screenshot = Buffer.from('');
        // Don't add to errors - screenshot is not critical for functionality
      }

      // Check for excessive render count first
      const hasRenderLoop = renderCount > ComponentRunner.MAX_RENDER_COUNT;
      if (hasRenderLoop) {
        errors.push(`Possible render loop: ${renderCount} createElement calls detected (likely infinite loop)`);
      }

      // Determine success
      const success = errors.length === 0 && 
                     !hasRenderLoop &&
                     !hasTimeout &&
                     executionResult.success;

      // Combine runtime errors with data errors
      const allErrors = [...errors, ...dataErrors];
      
      // Map runtime errors with source info and specific rules. JSX element-type errors are
      // graded by volume rather than dropped (see JSX_ERROR_FAILURE_THRESHOLD).
      const errorViolations: RuntimeErrorViolation[] = runtimeErrorsWithSource
        .map(e => ComponentRunner.buildRuntimeErrorViolation(e, debug));
      
      // Add timeout error if detected
      if (hasTimeout) {
        errorViolations.push({
          message: `Component execution timed out after ${globalTimeout}ms`,
          severity: 'critical' as const,
          rule: 'timeout',
          line: 0,
          column: 0,
          source: 'test-harness' as const // This is a test harness timeout
        });
      }
      
      // Add render loop error if detected
      if (hasRenderLoop) {
        errorViolations.push({
          message: `Possible render loop: ${renderCount} createElement calls detected (likely infinite loop)`,
          severity: 'critical' as const,
          rule: 'render-loop',
          line: 0,
          column: 0,
          source: 'test-harness' as const // This is a test harness detection
        });
      }
      
      // Add data errors without source
      dataErrors.forEach(e => {
        errorViolations.push({
          message: e,
          severity: 'critical' as const,
          rule: 'runtime-error',
          line: 0,
          column: 0,
          source: 'user-component' as const // Data errors are from user's data access code
        });
      });
      
      // Check warnings for critical patterns and move them to errors
      const criticalWarningViolations: Violation[] = [];
      const regularWarnings: string[] = [];
      
      warnings.forEach(w => {
        if (ComponentRunner.CRITICAL_WARNING_PATTERNS.some(pattern => pattern.test(w))) {
          // This is a critical warning - add to errors
          criticalWarningViolations.push({
            message: w,
            severity: 'critical' as const,
            rule: 'critical-react-warning',
            line: 0,
            column: 0,
            source: 'react-framework' as const
          });
        } else {
          // Regular warning
          regularWarnings.push(w);
        }
      });
      
      // Combine all error violations
      const combinedErrors = [...errorViolations, ...criticalWarningViolations];

      // Reclassify any browser crash errors before calculating success metrics
      const { violations: allErrorViolations, hasBrowserCrash } =
        ComponentRunner.reclassifyBrowserCrashErrors(combinedErrors);

      // Calculate codeExecutionSuccess: no critical/high errors excluding browser-crash
      // Medium, low, and warning severity don't affect this metric
      const nonCrashCriticalHighErrors = allErrorViolations.filter(e =>
        (e.severity === 'critical' || e.severity === 'high') && e.rule !== 'browser-crash'
      );
      const codeExecutionSuccess = nonCrashCriticalHighErrors.length === 0;

      FinalizePendingDataAccess(dataAccess);

      // Surface capped data calls as their own warnings, so a downstream evaluator does not
      // read a deliberately truncated render as a defect.
      const capWarnings: Violation[] = dataAccess
        .filter(d => d.capped)
        .map(d => ({
          message:
            `Data capped: ${d.kind} "${d.target}" returned ${d.rowsReturned} of ${d.totalRowCount} rows ` +
            `(harness ceiling ${d.appliedMaxRows}). Values aggregated in the component from this ` +
            `result are computed over partial data.`,
          severity: 'medium' as const,
          rule: 'data-row-cap',
          line: 0,
          column: 0
        }));

      let accessibilityAudit: AccessibilityAuditResult | undefined;
      const accessibilityErrorViolations: Violation[] = [];
      const accessibilityWarningViolations: Violation[] = [];
      if (options.accessibilityAudit) {
        const auditOptions: AccessibilityAuditOptions =
          options.accessibilityAudit === true ? {} : { ...options.accessibilityAudit, throwOnFailure: false };
        try {
          accessibilityAudit = await RunAccessibilityAudit(page, auditOptions);
          const mappedA11y = ToHarnessAccessibilityViolations(accessibilityAudit);
          for (const violation of mappedA11y) {
            if (violation.severity === 'critical' || violation.severity === 'high') {
              accessibilityErrorViolations.push(violation);
            } else {
              accessibilityWarningViolations.push(violation);
            }
          }
        } catch (auditError: unknown) {
          const auditMsg = auditError instanceof Error ? auditError.message : String(auditError);
          accessibilityErrorViolations.push({
            rule: 'a11y/audit-runner-error',
            severity: 'high',
            message: `Accessibility audit failed to execute: ${auditMsg}`,
            line: 0,
            column: 0,
            source: 'test-harness',
          });
        }
      }

      const blockedNetworkRequests = this.browserManager.GetBlockedRequests(page);
      const proxyBlockedNetworkRequests = [...new Set(this.browserManager.GetProxyBlockedRequests().slice(proxyBlockedBefore))];
      const result: ComponentExecutionResult = {
        success:
          success &&
          dataErrors.length === 0 &&
          criticalWarningViolations.length === 0 &&
          (accessibilityAudit ? accessibilityAudit.passed : true) &&
          accessibilityErrorViolations.length === 0, // Fail on critical warnings and blocking a11y findings
        html,
        errors: [...allErrorViolations, ...accessibilityErrorViolations],
        browserCrash: hasBrowserCrash,
        warnings: [
          ...regularWarnings.map(w => ({
            message: w,
            severity: 'low' as const,
            rule: 'warning',
            line: 0,
            column: 0
          })),
          ...capWarnings,
          ...ComponentRunner.buildUnavailableUtilityWarnings(unavailableUtilities),
          ...ComponentRunner.buildBlockedRequestWarnings(blockedNetworkRequests),
          ...accessibilityWarningViolations,
        ],
        console: consoleLogs,
        screenshot,
        executionTime: Date.now() - startTime,
        renderCount,
        codeExecutionSuccess,
        dataAccess,
        blockedNetworkRequests,
        proxyBlockedNetworkRequests,
        sourceMaps: (this as any)._lastSourceMaps,
        ...(accessibilityAudit ? { accessibilityAudit } : {}),
      };

      if (debug) {
        this.dumpDebugInfo(result);
      }

      // Call onPageReady callback if provided, giving the caller access to the live page
      if (options.onPageReady) {
        try {
          await options.onPageReady(page, result);
        } catch (callbackError) {
          const callbackMessage = callbackError instanceof Error ? callbackError.message : String(callbackError);
          if (debug) {
            console.log(`\n⚠️ onPageReady callback error: ${callbackMessage}`);
          }
          result.errors.push({
            message: `onPageReady callback error: ${callbackMessage}`,
            severity: 'medium' as const,
            rule: 'page-ready-callback',
            line: 0,
            column: 0
          });
        }
      }

      return result;

    } catch (error) {
      // For catch block errors, we need to handle them specially
      const errorMessage = error instanceof Error ? error.message : String(error);

      // Create initial error violations - the caught error plus any data errors
      const initialViolations: Violation[] = [{
        message: errorMessage,
        severity: 'critical' as const,
        rule: 'runtime-error',
        line: 0,
        column: 0,
        source: 'test-harness' as const
      }];

      // Add any data errors
      dataErrors.forEach(e => {
        initialViolations.push({
          message: e,
          severity: 'critical' as const,
          rule: 'runtime-error',
          line: 0,
          column: 0,
          source: 'user-component' as const
        });
      });

      // Reclassify any browser crash errors using the shared helper
      const { violations: errorViolations, hasBrowserCrash } =
        ComponentRunner.reclassifyBrowserCrashErrors(initialViolations);

      // Calculate codeExecutionSuccess: no critical/high errors excluding browser-crash
      // Medium, low, and warning severity don't affect this metric
      const nonCrashCriticalHighErrors = errorViolations.filter(e =>
        (e.severity === 'critical' || e.severity === 'high') && e.rule !== 'browser-crash'
      );
      const codeExecutionSuccess = nonCrashCriticalHighErrors.length === 0;
      FinalizePendingDataAccess(dataAccess);

      const blockedNetworkRequests = this.browserManager.GetBlockedRequests(page);
      const proxyBlockedNetworkRequests = [...new Set(this.browserManager.GetProxyBlockedRequests().slice(proxyBlockedBefore))];
      const result: ComponentExecutionResult = {
        success: false,
        html: '',
        errors: errorViolations,
        warnings: [
          ...warnings.map(w => ({
            message: w,
            severity: 'low' as const,
            rule: 'warning',
            line: 0,
            column: 0
          })),
          ...ComponentRunner.buildUnavailableUtilityWarnings(unavailableUtilities),
          ...ComponentRunner.buildBlockedRequestWarnings(blockedNetworkRequests),
        ],
        console: consoleLogs,
        executionTime: Date.now() - startTime,
        renderCount,
        browserCrash: hasBrowserCrash,
        codeExecutionSuccess,
        // Data calls made before the failure still describe what the component reached for.
        dataAccess,
        blockedNetworkRequests,
        proxyBlockedNetworkRequests,
      };

      if (debug) {
        if (hasBrowserCrash && codeExecutionSuccess) {
          console.log('\n⚠️ Browser crashed but code executed successfully - component worked fine');
          console.log('   codeExecutionSuccess=true, no need to regenerate');
        } else {
          console.log('\n❌ Component execution failed with error:', error);
        }
        this.dumpDebugInfo(result);
      }

      return result;
    } finally {
      // Clean up: close the page after each test execution
      // This is important because getPage() now creates a new page each time
      // Closing the page ensures clean isolation between test runs
      try {
        await this.browserManager.ClosePage(page);
      } catch (closeError) {
        // Ignore errors when closing the page
        if (debug) {
          console.log('Note: Error closing page (this is usually harmless):', closeError);
        }
      }
    }
  }

  /** @deprecated Use {@link ExecuteComponent}. */
  async executeComponent(options: ComponentExecutionOptions): Promise<ComponentExecutionResult> {
    return this.ExecuteComponent(options);
  }

  /**
   * Load core runtime libraries into the page (React, ReactDOM, Babel, MJRuntime).
   * - `target === 'displays'`: injects locally bundled React 19.1.0 + ReactDOM 19.1.0 +
   *   `@memberjunction/ui-primitives-core` (17 primitives) + `@memberjunction/display-react`
   *   (15 pure display widgets) + CSS tokens + local `@babel/standalone` + `runtime.umd.js`
   *   with zero external CDN requests.
   * - `target === 'legacy'`: loads the exact MJ 6.2 runtime (React 18.2, ReactDOM 18.2,
   *   Babel 7.24.4 via `getCoreRuntimeLibraries`) + `runtime.umd.js`.
   */
  private async loadRuntimeLibraries(page: any, debug: boolean = false, target: ComponentTarget = 'displays') {
    if (target === 'displays') {
      const artifacts = ComponentRunner.loadDisplaysBundleArtifacts(debug);
      await page.addStyleTag({ content: artifacts.css });
      await page.addScriptTag({ content: artifacts.js });
      await page.addScriptTag({ content: artifacts.babel });
      await page.addScriptTag({ content: artifacts.runtime });

      const loaded = await page.evaluate(() => ({
        React: typeof (window as any).React !== 'undefined',
        ReactDOM: typeof (window as any).ReactDOM !== 'undefined',
        Babel: typeof (window as any).Babel !== 'undefined',
        MJRuntime: typeof (window as any).MJReactRuntime !== 'undefined',
        Primitives: typeof (window as any).__mjPrimitivesRegistry !== 'undefined',
        PureDisplays: typeof (window as any).__mjPureDisplayWidgets !== 'undefined',
      }));
      if (!loaded.React || !loaded.ReactDOM || !loaded.Babel || !loaded.MJRuntime || !loaded.Primitives || !loaded.PureDisplays) {
        throw new Error(`Failed to load required displays runtime libraries: ${JSON.stringify(loaded)}`);
      }
      if (debug) {
        console.log('✅ Bundled displays runtime libraries loaded (React 19 + primitives + displays + Babel + MJReactRuntime).');
      }
      return;
    }

    // Target === 'legacy': exact MJ 6.2 runtime (React 18.2 + ReactDOM 18.2 + Babel 7.24.4)
    const { getCoreRuntimeLibraries } = await import('@memberjunction/react-runtime');
    const coreLibraries = getCoreRuntimeLibraries(debug);
    this.browserManager.AllowNetworkUrls(CoreRuntimeNetworkUrls(coreLibraries));
    
    // Helper function to load scripts with timeout and fallback URLs
    const loadScriptWithTimeout = async (urls: string[], timeout: number = 10000) => {
      let lastError: unknown;
      for (const url of urls) {
        try {
          await Promise.race([
            page.addScriptTag({ url }),
            new Promise((_, reject) => 
              setTimeout(() => reject(new Error(`Script load timeout: ${url}`)), timeout)
            )
          ]);
          return;
        } catch (error) {
          lastError = error;
        }
      }
      throw new Error(`Failed to load script ${urls[0]}: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
    };
    
    // Load the core libraries (React 18.2, ReactDOM 18.2, Babel 7.24.4) into the Playwright page context
    for (const lib of coreLibraries) {
      if (lib.cdnUrl) {
        const urls = [lib.cdnUrl, ...(lib.fallbackCdnUrls ?? [])];
        await loadScriptWithTimeout(urls);
        if (debug) {
          console.log(`  ✓ Loaded ${lib.displayName} (${lib.globalVariable})`);
        }
      }
    }
    
    // Load the real MemberJunction React Runtime UMD bundle
    if (ComponentRunner.cachedRuntimeUmdBundle === null) {
      const runtimePath = _require.resolve('@memberjunction/react-runtime/dist/runtime.umd.js');
      ComponentRunner.cachedRuntimeUmdBundle = readFileSync(runtimePath, 'utf-8');
    }
    
    // Inject the UMD bundle into the page
    await page.addScriptTag({ content: ComponentRunner.cachedRuntimeUmdBundle });

    // Verify everything loaded
    const loaded = await page.evaluate(() => {
      return {
        React: typeof (window as any).React !== 'undefined',
        ReactDOM: typeof (window as any).ReactDOM !== 'undefined',
        Babel: typeof (window as any).Babel !== 'undefined',
        MJRuntime: typeof (window as any).MJReactRuntime !== 'undefined'
      };
    });

    if (!loaded.React || !loaded.ReactDOM || !loaded.Babel || !loaded.MJRuntime) {
      throw new Error('Failed to load required core libraries');
    }
    
    if (debug) {
      console.log('✅ Core legacy runtime libraries loaded (React 18.2). Component libraries will be loaded by the runtime.');
    }
  }

  /**
   * Load component-specific libraries from CDN
   */
  private async loadComponentLibraries(
    page: any, 
    specLibraries: any[], 
    allLibraries: MJComponentLibraryEntity[],
    debug: boolean = false
  ): Promise<void> {
    
    if (debug) {
      console.log('📚 Loading component libraries:');
      console.log('  🔍 Component requires libraries:', specLibraries.map(l => l.name));
      console.log('  📦 Total available ComponentLibrary entries:', allLibraries.length);
      console.log('  📋 Sample of available libraries (first 10):');
      allLibraries.slice(0, 10).forEach(lib => {
        console.log(`    - ${lib.Name}@${lib.Version} (${lib.Status})`);
      });
    }

    // Create a map of library definitions from allLibraries
    const libraryMap = new Map<string, MJComponentLibraryEntity>();
    for (const lib of allLibraries) {
      libraryMap.set(lib.Name.toLowerCase(), lib);
    }

    // Load each library the component needs
    for (const specLib of specLibraries) {
      const libDef = libraryMap.get(specLib.name.toLowerCase());
      
      if (!libDef) {
        console.warn(`⚠️ Library ${specLib.name} not found in metadata`);
        continue;
      }

      if (debug) {
        console.log(`📦 Loading ${specLib.name}:`, {
          cdnUrl: libDef.CDNUrl,
          globalVariable: libDef.GlobalVariable,
          dependencies: libDef.Dependencies ? JSON.parse(libDef.Dependencies) : null
        });
      }

      // Load CSS if available
      if (libDef.CDNCssUrl) {
        const cssUrls = libDef.CDNCssUrl.split(',').map(url => url.trim());
        for (const cssUrl of cssUrls) {
          if (cssUrl) {
            await page.addStyleTag({ url: cssUrl });
            if (debug) {
              console.log(`  🎨 Loaded CSS: ${cssUrl}`);
            }
          }
        }
      }

      // Load the library script with timeout protection
      if (libDef.CDNUrl) {
        try {
          // Add timeout for library loading (Recommendation #3)
          await Promise.race([
            page.addScriptTag({ url: libDef.CDNUrl }),
            new Promise((_, reject) => 
              setTimeout(() => reject(new Error(`Library load timeout: ${libDef.CDNUrl}`)), 10000)
            )
          ]);
          
          // Verify the library loaded
          const isLoaded = await page.evaluate((globalVar: string) => {
            return typeof (window as any)[globalVar] !== 'undefined';
          }, libDef.GlobalVariable);

          if (isLoaded) {
            if (debug) {
              console.log(`  📦 Loaded ${specLib.name} (available as ${libDef.GlobalVariable})`);
            }
          } else {
            // Some libraries (like @mui/material) may load successfully but not attach to window
            // Check if we can at least verify the script loaded
            if (debug) {
              console.log(`  📦 Loaded ${specLib.name} from CDN (global variable ${libDef.GlobalVariable} may not be exposed)`);
            }
          }
        } catch (error) {
          console.error(`  ❌ Error loading ${specLib.name} from ${libDef.CDNUrl}:`, error);
        }
      }
    }

    if (debug) {
      // Log all available global variables that look like libraries
      // Get all the global variables we expect from the spec
      const expectedGlobals = specLibraries.map(lib => {
        const libDef = libraryMap.get(lib.name.toLowerCase());
        return libDef?.GlobalVariable;
      }).filter(Boolean);
      
      const globals = await page.evaluate((expected: string[]) => {
        const relevantGlobals: Record<string, string> = {};
        // Check the expected globals from the spec
        for (const key of expected) {
          if ((window as any)[key]) {
            relevantGlobals[key] = typeof (window as any)[key];
          } else {
            relevantGlobals[key] = 'NOT FOUND';
          }
        }
        // Also check some common library globals
        const commonKeys = ['Recharts', 'chroma', '_', 'moment', 'dayjs', 'Chart', 'GSAP', 'gsap', 'lottie'];
        for (const key of commonKeys) {
          if (!(key in relevantGlobals) && (window as any)[key]) {
            relevantGlobals[key] = typeof (window as any)[key];
          }
        }
        return relevantGlobals;
      }, expectedGlobals as string[]);
      console.log('🌍 Available library globals:', globals);
    }
  }

  /**
   * Set up error tracking in the page
   * @deprecated Moved inline to page.evaluate after library loading to avoid false positives
   */
  private async setupErrorTracking_DEPRECATED(page: any, componentSpec: ComponentSpec, allLibraries?: MJComponentLibraryEntity[]) {
    await page.evaluate(({ spec, availableLibraries }: { spec: any; availableLibraries: any[] }) => {
      // Initialize error tracking
      (window as any).__testHarnessRuntimeErrors = [];
      (window as any).__testHarnessConsoleErrors = [];
      (window as any).__testHarnessConsoleWarnings = [];
      (window as any).__testHarnessTestFailed = false;
      (window as any).__testHarnessRenderCount = 0;

      // Track renders and detect invalid element types
      const originalCreateElement = (window as any).React?.createElement;
      if (originalCreateElement) {
        (window as any).React.createElement = function(type: any, props: any, ...children: any[]) {
          (window as any).__testHarnessRenderCount++;
          
          // Enhanced error detection for invalid element types
          if (type !== null && type !== undefined) {
            const typeOf = typeof type;
            
            // Check for the common "object instead of component" error
            if (typeOf === 'object' && !(window as any).React.isValidElement(type)) {
              // Try to get a meaningful name for the object
              let objectInfo = 'unknown object';
              try {
                if (type.constructor && type.constructor.name) {
                  objectInfo = type.constructor.name;
                } else if (type.name) {
                  objectInfo = type.name;
                } else {
                  // Try to show what properties it has
                  const keys = Object.keys(type).slice(0, 5);
                  if (keys.length > 0) {
                    objectInfo = `object with properties: ${keys.join(', ')}`;
                  }
                }
              } catch (e) {
                // Ignore errors in trying to get object info
              }
              
              // Generate helpful error message
              const errorMsg = [
                `Invalid JSX element type: React received an object (${objectInfo}) instead of a React component function.`,
                '',
                'This often occurs when JSX elements or React.createElement receive an object instead of a valid component function.',
                '',
                'Inspect all instances where you are using JSX elements that come from libraries or components to ensure they are properly referenced.',
                '',
                'The exact fix depends on the specific library or component structure.'
              ].join('\\n');
              
              // Log to both console and error tracking
              console.error('🔴 Invalid JSX Element Type Detected:', errorMsg);
              
              // Store the error for later collection
              (window as any).__testHarnessRuntimeErrors = (window as any).__testHarnessRuntimeErrors || [];
              (window as any).__testHarnessRuntimeErrors.push({
                message: errorMsg,
                type: 'invalid-element-type',
                phase: 'createElement',
                source: 'enhanced-detection',
                elementInfo: objectInfo
              });
              
              // Still try to call the original to get React's error too
              // This will provide the component stack trace
            }
          } else if (type === undefined) {
            // Undefined component - likely a failed destructure or missing import
            const errorMsg = [
              'Invalid JSX element type: component is undefined.',
              '',
              'This occurs when a JSX element references a component that is undefined at runtime.',
              '',
              'Inspect how this component is being accessed - it may not exist in the expected location or may have a different name.',
              '',
              'Check that the component exists in your dependencies or libraries and is properly referenced.'
            ].join('\\n');
            
            console.error('🔴 Undefined JSX Component:', errorMsg);
            
            (window as any).__testHarnessRuntimeErrors = (window as any).__testHarnessRuntimeErrors || [];
            (window as any).__testHarnessRuntimeErrors.push({
              message: errorMsg,
              type: 'undefined-component',
              phase: 'createElement',
              source: 'enhanced-detection'
            });
          }
          
          // Call original createElement
          return originalCreateElement.call(this, type, props, ...children);
        };
      }

      // Override console.error
      const originalConsoleError = console.error;
      console.error = function(...args: any[]) {
        const errorText = args.map(arg =>
          typeof arg === 'object' ? JSON.stringify(arg) : String(arg)
        ).join(' ');

        // React dev-mode emits Rules-of-Hooks violations as "Warning:" messages.
        // Promote these to test-failing errors so the Code Fixer sees them directly.
        const hookRuleMessages = [
          'Rendered more hooks than during the previous render',
          'Rendered fewer hooks than expected',
          'change in the order of Hooks called',
          'Hooks can only be called inside the body of a function component',
        ];
        const isHookRuleViolation = hookRuleMessages.some(m => errorText.includes(m));

        if (isHookRuleViolation) {
          (window as any).__testHarnessRuntimeErrors = (window as any).__testHarnessRuntimeErrors || [];
          (window as any).__testHarnessRuntimeErrors.push({
            message: errorText,
            stack: new Error().stack,
            type: 'react-hooks-rules',
            source: 'react-framework',
          });
          (window as any).__testHarnessTestFailed = true;
          originalConsoleError.apply(console, args);
          return;
        }

        // Check if this is a warning rather than an error
        // React warnings typically start with "Warning:" or contain warning-related text
        const isWarning =
          errorText.includes('Warning:') ||
          errorText.includes('DevTools') ||
          errorText.includes('deprecated') ||
          errorText.includes('has been renamed') ||
          errorText.includes('will be removed') ||
          errorText.includes('Consider using') ||
          errorText.includes('Please update') ||
          (errorText.includes('React') && errorText.includes('recognize the')) || // Prop warnings
          (errorText.includes('React') && errorText.includes('Invalid'));

        if (isWarning) {
          // Track as warning, don't fail the test
          (window as any).__testHarnessConsoleWarnings.push(errorText);
        } else {
          // Real error - track and fail the test
          (window as any).__testHarnessConsoleErrors.push(errorText);
          (window as any).__testHarnessTestFailed = true;
        }

        originalConsoleError.apply(console, args);
      };

      // Helper function to analyze undefined identifiers
      const analyzeUndefinedIdentifier = (identifier: string, spec: any, availableLibraries: any[]) => {
        const result = {
          isInSpecLibraries: false,
          isInSpecDependencies: false,
          isAvailableLibrary: false,
          matchedLibrary: null as any,
          specLibraries: spec?.libraries || [],
          specDependencies: spec?.dependencies || []
        };
        
        // Check if it's in spec libraries
        result.isInSpecLibraries = result.specLibraries.some(
          (lib: any) => lib.globalVariable === identifier
        );
        
        // Check if it's in spec dependencies  
        result.isInSpecDependencies = result.specDependencies.some(
          (dep: any) => dep.name === identifier
        );
        
        // Check against ALL available libraries (case-insensitive)
        if (availableLibraries) {
          const availableLib = availableLibraries.find(
            (lib: any) => lib.GlobalVariable && 
                         lib.GlobalVariable.toLowerCase() === identifier.toLowerCase()
          );
          
          if (availableLib) {
            result.isAvailableLibrary = true;
            result.matchedLibrary = availableLib;
          }
        }
        
        return result;
      };

      // Helper function to generate guidance message
      const generateGuidance = (identifier: string, analysis: any) => {
        // Case 1: Trying to use a library not in their spec
        if (analysis.isAvailableLibrary && !analysis.isInSpecLibraries) {
          const libList = analysis.specLibraries.length > 0
            ? analysis.specLibraries.map((l: any) => l.globalVariable || l.name).filter(Boolean).join(', ')
            : 'no third-party libraries';
            
          return `${identifier} is not defined. It appears you're trying to use the ${analysis.matchedLibrary.Name} library. ` +
                 `You do NOT have access to this library. ` +
                 `Your architect gave you access to: ${libList}. ` +
                 `You must work within these constraints and cannot load additional libraries.`;
        }
        
        // Case 2: Should be a component but not properly accessed
        if (analysis.isInSpecDependencies) {
          return `${identifier} is not defined. This component exists in your dependencies. ` +
                 `Ensure you've destructured it: const { ${identifier} } = components; ` +
                 `or accessed it as: components.${identifier}`;
        }
        
        // Case 3: Not a valid library or component
        const libList = analysis.specLibraries.length > 0
          ? `Available libraries: ${analysis.specLibraries.map((l: any) => l.globalVariable || l.name).filter(Boolean).join(', ')}`
          : 'No third-party libraries are available';
          
        const depList = analysis.specDependencies.length > 0
          ? `Available components: ${analysis.specDependencies.map((d: any) => d.name).join(', ')}`
          : 'No component dependencies are available';
          
        return `${identifier} is not defined. This is not a valid library or component in your specification. ` +
               `${libList}. ${depList}. ` +
               `You must only use the libraries and components specified in your component specification.`;
      };

      // Global error handler
      window.addEventListener('error', (event) => {
        // Check for "X is not defined" errors
        const notDefinedMatch = event.message?.match(/^(\w+) is not defined$/);
        
        if (notDefinedMatch) {
          const identifier = notDefinedMatch[1];
          
          // Analyze what this identifier might be
          const analysis = analyzeUndefinedIdentifier(identifier, spec, availableLibraries);
          
          // Generate specific guidance
          const guidance = generateGuidance(identifier, analysis);
          
          // Store enhanced error with specific guidance
          (window as any).__testHarnessRuntimeErrors.push({
            message: guidance,
            stack: event.error?.stack,
            type: 'undefined-identifier',
            source: 'user-component',
            identifier: identifier
          });
          (window as any).__testHarnessTestFailed = true;
          return;
        }
        
        // Handle other errors as before
        let source = 'user-component';  // Default to user component
        if (event.message && event.message.includes('Script error')) {
          source = 'runtime-wrapper';
        }
        
        (window as any).__testHarnessRuntimeErrors.push({
          message: event.error?.message || event.message,
          stack: event.error?.stack,
          type: 'runtime',
          source: source
        });
        (window as any).__testHarnessTestFailed = true;
      });

      // Unhandled promise rejection handler
      window.addEventListener('unhandledrejection', (event) => {
        (window as any).__testHarnessRuntimeErrors.push({
          message: 'Unhandled Promise Rejection: ' + (event.reason?.message || event.reason),
          stack: event.reason?.stack,
          type: 'promise-rejection',
          source: 'user-component'  // Async errors are likely from user code
        });
        (window as any).__testHarnessTestFailed = true;
        event.preventDefault();
      });
    }, { spec: componentSpec, availableLibraries: allLibraries || [] });
  }

  /**
   * Collect runtime errors from the page
   */
  private async collectRuntimeErrors(page: any): Promise<CollectedRuntimeError[]> {
    const errorData = await page.evaluate(() => {
      return {
        runtimeErrors: (window as any).__testHarnessRuntimeErrors || [],
        consoleErrors: (window as any).__testHarnessConsoleErrors || [],
        testFailed: (window as any).__testHarnessTestFailed || false,
        sourceMaps: (window as any).__testHarnessSourceMaps || {}
      };
    });

    // Store sourcemaps on the instance so executeComponent can attach them to the result.
    (this as any)._lastSourceMaps = errorData.sourceMaps;

    // Track unique errors and their counts
    const errorMap = new Map<string, {error: any; count: number}>();
    
    // Check if we have any specific React render errors
    const hasSpecificReactError = errorData.runtimeErrors.some((error: any) => 
      error.type === 'react-render-error' && 
      !error.message.includes('Script error')
    );

    // Process runtime errors with their source information
    errorData.runtimeErrors.forEach((error: any) => {
      // Skip generic "Script error" messages if we have more specific React errors
      if (hasSpecificReactError && 
          error.type === 'runtime' && 
          error.message === 'Script error.') {
        return; // Skip this generic error
      }
      
      // Map error types to specific rule names
      let rule = 'runtime-error';
      switch(error.type) {
        case 'invalid-element-type':
          rule = 'invalid-jsx-element';
          break;
        case 'undefined-component':
          rule = 'undefined-jsx-component';
          break;
        case 'undefined-identifier':
          rule = 'undefined-identifier';
          break;
        case 'react-render-error':
          rule = 'react-render-error';
          break;
        case 'react-hooks-rules':
          rule = 'react-hooks-rules';
          break;
        case 'render-loop':
          rule = 'infinite-render-loop';
          break;
        case 'registration-error':
          rule = 'component-registration-error';
          break;
        case 'execution-error':
          rule = 'execution-error';
          break;
        case 'harness-setup-error':
          rule = 'harness-setup-error';
          break;
        case 'component-load-error':
          rule = 'component-load-error';
          break;
        case 'runtime':
          rule = 'runtime-error';
          break;
        case 'promise-rejection':
          rule = 'unhandled-promise-rejection';
          break;
      }
      
      // Create a key for deduplication based on message and type
      const key = `${error.type}:${error.message}`;
      
      if (errorMap.has(key)) {
        // Increment count for duplicate
        errorMap.get(key)!.count++;
      } else {
        // Add new error
        errorMap.set(key, {
          error: {
            message: error.message,
            stack: error.stack,
            componentStack: error.componentStack,
            source: error.source,
            type: error.type,
            rule: rule
          },
          count: 1
        });
      }
    });

    // Process console errors
    errorData.consoleErrors.forEach((error: string) => {
      const key = `console-error:${error}`;

      if (errorMap.has(key)) {
        errorMap.get(key)!.count++;
      } else {
        errorMap.set(key, {
          error: {
            message: error,
            source: 'react-framework',
            type: 'console-error',
            rule: 'console-error'
          },
          count: 1
        });
      }
    });

    // Convert map to array with occurrence counts
    const errors: CollectedRuntimeError[] = [];
    errorMap.forEach(({error, count}) => {
      // Append count if > 1
      const message = count > 1
        ? `${error.message} (occurred ${count} times)`
        : error.message;

      errors.push({
        ...error,
        message,
        baseMessage: error.message,
        // Carried as a field, not only in the message, so severity can threshold on volume
        occurrences: count
      });
    });

    return errors;
  }

  /**
   * Collect warnings from the page (non-fatal issues)
   */
  private async collectWarnings(page: any): Promise<string[]> {
    const warningData = await page.evaluate(() => {
      return {
        consoleWarnings: (window as any).__testHarnessConsoleWarnings || []
      };
    });

    const warnings: string[] = [];

    warningData.consoleWarnings.forEach((warning: string) => {
      if (!warnings.includes(warning)) {
        warnings.push(warning);
      }
    });

    return warnings;
  }

  /**
   * Set up console logging
   */
  private setupConsoleLogging(
    page: any,
    consoleLogs: { type: string; text: string }[],
    warnings: string[]
  ): void {
    // Ceilings, not trimming. Normal runs land far below both — a passing component test was
    // observed at ~1,800 messages and 0.7MB — so these exist only to stop a component stuck
    // in a render or error loop from growing this array without bound. The harness shares a
    // heap with its host process, so an unbounded collector here is the host's problem too.
    const MAX_CONSOLE_MESSAGES = 5000;
    const MAX_MESSAGE_CHARS = 32 * 1024;

    // Membership test, not a linear scan: `warnings.includes` made de-duplication O(n^2) in
    // the number of distinct warnings, on the event loop everything else shares. `warnings`
    // stays an array because callers index it.
    const seenWarnings = new Set<string>(warnings);
    let overflowed = false;

    const record = (type: string, text: string): void => {
      const clipped = typeof text === 'string' && text.length > MAX_MESSAGE_CHARS
        ? `${text.slice(0, MAX_MESSAGE_CHARS)}… [truncated, ${text.length} chars]`
        : text;

      if (consoleLogs.length < MAX_CONSOLE_MESSAGES) {
        consoleLogs.push({ type, text: clipped });
      } else if (!overflowed) {
        // Record the overflow once, so a truncated run is never mistaken for a quiet one.
        overflowed = true;
        consoleLogs.push({
          type: 'warning',
          text: `[harness] console output exceeded ${MAX_CONSOLE_MESSAGES} messages; further `
              + `messages are not retained. This usually indicates a render or error loop.`,
        });
      }
    };

    page.on('console', (msg: any) => {
      const type = msg.type();
      const text = msg.text();

      record(type, text);

      // Note: We're already handling warnings in our console.error override
      // This catches any direct console.warn() calls
      if (type === 'warning' && !seenWarnings.has(text)) {
        seenWarnings.add(text);
        warnings.push(text);
      }
    });

    page.on('pageerror', (error: Error) => {
      record('error', error.message);
    });
  }

  private async buildLocalMJUtilities(contextUser: UserInfo, target: ComponentTarget = 'displays'): Promise<ComponentUtilities> {
    console.log("   Building local MJ utilities");
    const rv = new RunView();
    const rq = new RunQuery();
    const md = new Metadata(); // global-provider-ok: test/demo harness, single-provider context
    // Bound, because the component calls them as utilities.rv.RunView(...), not as rv.RunView(...).
    const baseUtilities: ComponentUtilities = {
      rv: {
        RunView: rv.RunView.bind(rv),
        RunViews: rv.RunViews.bind(rv)
      },
      rq: {
        RunQuery: rq.RunQuery.bind(rq)
      },
      md: {
        GetEntityObject: md.GetEntityObject.bind(md),
        Entities: md.Entities
      },
      ai: await this.BuildLocalSimpleAITools(contextUser)
    };
    if (target === 'displays') {
      try {
        const provider = Metadata.Provider; // global-provider-ok: test/demo harness, single-provider context
        // Server providers leave `CurrentUser` unset because the caller supplies `contextUser` per request.
        // Bind `contextUser` onto a Proxy view of the provider so in-realm viewing/querying transports
        // authenticate every RunView/RunQuery/UserViewEngine call as `contextUser`.
        const userBoundProvider =
          provider && contextUser
            ? new Proxy(provider, {
                get(targetProvider, prop) {
                  if (prop === 'CurrentUser') {
                    return contextUser;
                  }
                  const value = Reflect.get(targetProvider, prop, targetProvider);
                  return typeof value === 'function' ? value.bind(targetProvider) : value;
                },
              })
            : provider;
        baseUtilities.views = CreateViewingUtilities(
          CreateInRealmViewingTransport(userBoundProvider, rv),
          contextUser,
        );
        baseUtilities.queries = CreateQueryingUtilities(
          CreateInRealmQueryingTransport(userBoundProvider, rq),
        );
      } catch {
        // Provider may not be initialized in DB-less runs; fall back to rv/rq wrappers in exposeMJUtilities.
      }
    }
    return baseUtilities;
  }

  protected async BuildLocalSimpleAITools(contextUser: UserInfo): Promise<SimpleAITools> {
    // Use AIEngine directly since we're in Node.js with full MJ backend
    const aiEngine = AIEngine.Instance;
    await aiEngine.Config(false, contextUser);

    return {
      ExecutePrompt: async (params: SimpleExecutePromptParams): Promise<SimpleExecutePromptResult> => {
        try {
          // Get the appropriate model based on power level or preferences
          let model: MJAIModelEntityExtended | undefined;
          
          if (params.preferredModels && params.preferredModels.length > 0) {
            // Try to find one of the preferred models
            await aiEngine.Config(false, params.contextUser);
            const models = aiEngine.Models;
            for (const preferredModel of params.preferredModels) {
              model = models.find((m: MJAIModelEntityExtended) => 
                m.Name === preferredModel && 
                m.IsActive === true
              );
              if (model) break;
            }
          }
          
          // If no preferred model found, use power level selection
          if (!model) {
            if (params.modelPower === 'lowest') {
              // Get lowest power model by sorting in reverse
              await aiEngine.Config(false, params.contextUser);
              const llmModels = aiEngine.Models.filter((m: MJAIModelEntityExtended) => 
                m.AIModelType === 'LLM' && 
                m.IsActive === true
              );
              model = llmModels.sort((a: MJAIModelEntityExtended, b: MJAIModelEntityExtended) => (a.PowerRank || 0) - (b.PowerRank || 0))[0];
            } else if (params.modelPower === 'highest') {
              model = await aiEngine.GetHighestPowerLLM(undefined, params.contextUser);
            } else {
              // Default to medium - get a model in the middle range
              await aiEngine.Config(false, params.contextUser);
              const llmModels = aiEngine.Models.filter((m: MJAIModelEntityExtended) => 
                m.AIModelType === 'LLM' && 
                m.IsActive === true
              );
              const sortedModels = llmModels.sort((a: MJAIModelEntityExtended, b: MJAIModelEntityExtended) => (b.PowerRank || 0) - (a.PowerRank || 0));
              const midIndex = Math.floor(sortedModels.length / 2);
              model = sortedModels[midIndex] || sortedModels[0];
            }
          }
          
          // Build full conversation from messages if provided
          let fullUserPrompt = '';
          if (params.messages && params.messages.length > 0) {
            fullUserPrompt = params.messages
              .map(m => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.message}`)
              .join('\n');
          }
          
          // Execute the prompt using AIEngine
          const result = await aiEngine.SimpleLLMCompletion(
            fullUserPrompt || '',
            params.contextUser || {} as any, // Provide empty object if no context user
            params.systemPrompt,
            model
          );
          
          // Try to parse JSON if present
          let resultObject: any;
          try {
            // Look for JSON in the response
            const jsonMatch = result.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
            if (jsonMatch) {
              resultObject = JSON.parse(jsonMatch[0]);
            }
          } catch (e) {
            // Not JSON or failed to parse, that's ok
          }
          
          return {
            success: true,
            result: result,
            resultObject,
            modelName: model?.Name || 'Unknown'
          };
        } catch (error) {
          LogError(error);
          return {
            success: false,
            result: 'Failed to execute prompt: ' + (error instanceof Error ? error.message : String(error)),
            modelName: ''
          };
        }
      },
      
      EmbedText: async (params: SimpleEmbedTextParams): Promise<SimpleEmbedTextResult> => {
        try {
          // Handle both single string and array of strings
          const texts = Array.isArray(params.textToEmbed) 
            ? params.textToEmbed 
            : [params.textToEmbed];
          
          // Use appropriate embedding model based on size
          await aiEngine.Config(false, params.contextUser);
          
          // Get embedding models and filter by size preference
          const embeddingModels = aiEngine.Models.filter((m: MJAIModelEntityExtended) => 
            m.AIModelType === 'Embeddings' && 
            m.IsActive === true
          );
          
          // Select model based on size preference
          let model: MJAIModelEntityExtended;
          if (params.modelSize === 'small') {
            // Prefer local/smaller models for 'small'
            model = embeddingModels.find((m: MJAIModelEntityExtended) => m.Vendor === 'LocalEmbeddings') ||
                    embeddingModels.sort((a: MJAIModelEntityExtended, b: MJAIModelEntityExtended) => (a.PowerRank || 0) - (b.PowerRank || 0))[0];
          } else {
            // Use more powerful models for 'medium'
            model = embeddingModels.sort((a: MJAIModelEntityExtended, b: MJAIModelEntityExtended) => (b.PowerRank || 0) - (a.PowerRank || 0))[0];
          }
          
          if (!model) {
            throw new Error('No embedding model available');
          }
          
          // Generate embeddings for all texts
          const embeddings: number[][] = [];
          for (const text of texts) {
            const result = await aiEngine.EmbedText(model, text, undefined, { inputType: params.inputType });
            if (result && result.vector) {
              embeddings.push(result.vector);
            } else {
              throw new Error('Failed to generate embedding for text');
            }
          }
          
          // Return single embedding or array based on input
          const returnEmbeddings = Array.isArray(params.textToEmbed)
            ? embeddings
            : embeddings[0];
          
          return {
            result: returnEmbeddings,
            modelName: model.Name,
            vectorDimensions: embeddings[0]?.length || 0
          };
        } catch (error) {
          LogError(error);
          throw error; // Re-throw for embeddings as they're critical
        }
      },
      
      VectorService: new SimpleVectorService()
    };
  }

  /**
   * Expose MJ utilities to the browser context
   */
  private async exposeMJUtilities(
    page: any,
    options: ComponentExecutionOptions,
    dataErrors: string[],
    unavailableUtilities: Set<string>,
    dataAccess: DataAccessRecord[],
    debug: boolean = false,
    target: ComponentTarget = 'displays',
  ): Promise<void> {
    const isDisplaysTarget = target === 'displays';
    // Row ceilings for this run, resolved once rather than per call.
    const viewCeiling = options.dataCaps?.runViewMaxRows ?? DEFAULT_RUN_VIEW_MAX_ROWS;
    const queryCeiling = options.dataCaps?.runQueryMaxRows ?? DEFAULT_RUN_QUERY_MAX_ROWS;

    // Don't check if already exposed - we always start fresh after goto('about:blank')
    // The page.exposeFunction calls need to be made for each new page instance

    // Serialize contextUser to pass to the browser context
    // UserInfo is a simple object that can be serialized
    const serializedContextUser = JSON.parse(JSON.stringify(options.contextUser));
    
    // utilities - favor the one passed in by the caller, or fall back to the local ones
    const util: ComponentUtilities = options.utilities || await this.buildLocalMJUtilities(options.contextUser, target);

    // Create a lightweight mock metadata object with serializable data
    // This avoids authentication/provider issues in the browser context
    let entitiesData: unknown[] = [];
    try {
      // Try to get entities if available, otherwise use empty array
      if (util.md?.Entities) {
        // Project to the properties the in-page runtime reads, rather than deep-cloning the
        // whole EntityInfo graph. See `projectEntitiesForBrowser` for why this matters: the
        // value goes to `page.evaluate`, whose cost scales with NODE COUNT, and field
        // objects dominate that count on a wide schema.
        entitiesData = projectEntitiesForBrowser(util.md.Entities);
      } else {
        // Metadata.Entities not available, using empty array
      }
    } catch (error) {
      // Could not serialize entities
      entitiesData = [];
    }
    
    // Create the mock metadata structure with entities and user
    // Note: Don't include functions here as they can't be serialized
    // Include common properties that Metadata.Provider might need
    const mockMetadata = {
      Entities: entitiesData,
      CurrentUser: serializedContextUser,
      Applications: [],
      Queries: [],
      QueryFields: [],
      QueryCategories: [],
      QueryPermissions: [],
      Roles: [],
      Libraries: [],
      AuditLogTypes: [],
      Authorizations: [],
      VisibleExplorerNavigationItems: [],
      AllExplorerNavigationItems: []
    };
    
    // Inject both the contextUser and mock metadata into the page
    // Playwright only accepts a single argument, so wrap in an object
    await page.evaluate((data: { ctxUser: any; mockMd: any }) => {
      const { ctxUser, mockMd } = data;
      (window as any).__mjContextUser = ctxUser;
      
      // Add the EntityByName function directly in the browser context
      mockMd.EntityByName = (name: string) => {
        return mockMd.Entities.find((e: any) => e.Name === name) || null;
      };
      
      (window as any).__mjMockMetadata = mockMd;
      
      // IMPORTANT: Create global Metadata mock immediately to prevent undefined errors
      // This must be available before any component code runs
      if (!(window as any).Metadata) {
        (window as any).Metadata = {
          Provider: mockMd
        };
        // Created global Metadata mock with Provider (early)
      }
      
      // Received contextUser and mock metadata in browser
    }, { ctxUser: serializedContextUser, mockMd: mockMetadata });

    // Expose functions
    await page.exposeFunction('__mjGetEntityObject', async (entityName: string) => {
      try {
        const entity = await util.md.GetEntityObject(entityName, options.contextUser);
        return entity;
      } catch (error) {
        console.error('Error in __mjGetEntityObject:', error);
        return null;
      }
    });

    await page.exposeFunction('__mjGetEntities', () => {
      try {
        // Return the entities array or empty array if not available
        return entitiesData;
      } catch (error) {
        console.error('Error in __mjGetEntities:', error);
        return [];
      }
    });

    await page.exposeFunction('__mjRunView', async (params: RunViewParams) => {
      const viewTarget = ResolveViewTarget(params);
      const maxRows = ResolveDataCapMaxRows(params.MaxRows, viewCeiling);
      const startedAt = Date.now();
      const placeholder = StartDataAccessRecord(dataAccess, 'RunView', viewTarget, maxRows, startedAt);
      try {
        const result = await util.rv.RunView({ ...params, MaxRows: maxRows.applied }, options.contextUser);

        const record = BuildDataAccessRecord('RunView', viewTarget, result, maxRows, Date.now() - startedAt);
        SettleDataAccessRecord(placeholder, record);

        // Debug logging for completed calls
        if (debug) {
          console.log(record.error
            ? `❌ RunView FAILED: View="${viewTarget.target}" — ${record.error}`
            : `💾 RunView SUCCESS: View="${viewTarget.target}" Rows=${record.rowsReturned}${DescribeDataCap(record)}`);
          if (params.ExtraFilter) {
            console.log(`   Filter: ${params.ExtraFilter}`);
          }
        }

        // Field-type hints so the page can hand the component Explorer-shaped rows (6.3+ only;
        // Target: 'legacy' preserves 6.2 raw JSON-serialized string dates and plain objects).
        return isDisplaysTarget ? WithRowTypeHints(result, util.md?.Entities, params) : result;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);

        SettleDataAccessRecord(placeholder, {
          kind: 'RunView', target: viewTarget.target, identity: viewTarget.identity, rowsReturned: 0, capped: false,
          appliedMaxRows: maxRows.applied, requestedMaxRows: maxRows.requested,
          durationMs: Date.now() - startedAt, error: errorMessage,
        });

        // Debug logging for errors
        if (debug) {
          console.log(`❌ RunView FAILED: View="${viewTarget.target}"`);
          console.log(`   Error: ${errorMessage}`);
        } else {
          console.error('Error in __mjRunView:', errorMessage);
        }

        // Collect this error for the test report
        dataErrors.push(`RunView error: ${errorMessage} (View: ${viewTarget.target})`);

        // Return error result that won't crash the component
        return { Success: false, ErrorMessage: errorMessage, Results: [] };
      }
    });

    await page.exposeFunction('__mjRunViews', async (params: RunViewParams[]) => {
      const perCallMaxRows = params.map(p => ResolveDataCapMaxRows(p.MaxRows, viewCeiling));
      const startedAt = Date.now();
      const placeholders = params.map((p, i) =>
        StartDataAccessRecord(dataAccess, 'RunViews', ResolveViewTarget(p), perCallMaxRows[i], startedAt)
      );
      try {
        const results = await util.rv.RunViews(
          params.map((p, i) => ({ ...p, MaxRows: perCallMaxRows[i].applied })),
          options.contextUser
        );

        // One record per view in the batch — a batch that partially returns data is a
        // meaningfully different signal from one that returns none.
        const elapsed = Date.now() - startedAt;
        const records = params.map((p, i) => BuildDataAccessRecord(
          'RunViews', ResolveViewTarget(p), results[i], perCallMaxRows[i], elapsed
        ));
        records.forEach((r, i) => SettleDataAccessRecord(placeholders[i], r));

        // Debug logging for completed calls
        if (debug) {
          console.log(`💾 RunViews completed: ${params.length} queries executed`);
          records.forEach((r, i) => {
            console.log(r.error
              ? `   [${i+1}] Entity="${r.target}" FAILED — ${r.error}`
              : `   [${i+1}] Entity="${r.target}" Rows=${r.rowsReturned}${DescribeDataCap(r)}`);
          });
        }

        return isDisplaysTarget
          ? results.map((r, i) => WithRowTypeHints(r, util.md?.Entities, params[i]))
          : results;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        const entities = params.map(p => DescribeViewTarget(p)).join(', ');

        // RunViews fails as a batch, so every view in it failed.
        params.forEach((p, i) => SettleDataAccessRecord(placeholders[i], {
          kind: 'RunViews', ...ResolveViewTarget(p), rowsReturned: 0, capped: false,
          appliedMaxRows: perCallMaxRows[i].applied, requestedMaxRows: perCallMaxRows[i].requested,
          durationMs: Date.now() - startedAt, error: errorMessage,
        }));

        // Debug logging for errors
        if (debug) {
          console.log(`❌ RunViews FAILED: Entities=[${entities}]`);
          console.log(`   Error: ${errorMessage}`);
        } else {
          console.error('Error in __mjRunViews:', errorMessage);
        }
        
        // Collect this error for the test report
        dataErrors.push(`RunViews error: ${errorMessage} (Entities: ${entities})`);
        
        // Return error results that won't crash the component
        return params.map(() => ({ Success: false, ErrorMessage: errorMessage, Results: [] }));
      }
    });

    await page.exposeFunction('__mjRunQuery', async (params: RunQueryParams) => {
      const queryIdentifier = ResolveQueryTarget(params);
      const maxRows = ResolveDataCapMaxRows(params.MaxRows, queryCeiling);
      const startedAt = Date.now();
      const placeholder = StartDataAccessRecord(dataAccess, 'RunQuery', queryIdentifier, maxRows, startedAt);
      try {
        const result = await util.rq.RunQuery({ ...params, MaxRows: maxRows.applied }, options.contextUser);

        const record = BuildDataAccessRecord('RunQuery', queryIdentifier, result, maxRows, Date.now() - startedAt);
        SettleDataAccessRecord(placeholder, record);

        // Debug logging for completed calls
        if (debug) {
          console.log(record.error
            ? `❌ RunQuery FAILED: Query="${queryIdentifier.target}" — ${record.error}`
            : `💾 RunQuery SUCCESS: Query="${queryIdentifier.target}" Rows=${record.rowsReturned}${DescribeDataCap(record)}`);
          if (params.Parameters && Object.keys(params.Parameters).length > 0) {
            console.log(`   Parameters:`, params.Parameters);
          }
        }

        return result;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);

        SettleDataAccessRecord(placeholder, {
          kind: 'RunQuery', target: queryIdentifier.target, identity: queryIdentifier.identity, rowsReturned: 0, capped: false,
          appliedMaxRows: maxRows.applied, requestedMaxRows: maxRows.requested,
          durationMs: Date.now() - startedAt, error: errorMessage,
        });

        // Debug logging for errors
        if (debug) {
          console.log(`❌ RunQuery FAILED: Query="${queryIdentifier.target}"`);
          console.log(`   Error: ${errorMessage}`);
        } else {
          console.error('Error in __mjRunQuery:', errorMessage);
        }
        
        // Collect this error for the test report
        dataErrors.push(`RunQuery error: ${errorMessage} (Query: ${queryIdentifier.target})`);
        
        // Return error result that won't crash the component
        return { Success: false, ErrorMessage: errorMessage, Results: [] };
      }
    });

    // Expose AI tools
    await page.exposeFunction('__mjExecutePrompt', async (params: SimpleExecutePromptParams) => {
      if (typeof util.ai?.ExecutePrompt !== 'function') {
        unavailableUtilities.add('utilities.ai.ExecutePrompt');
        return { success: false, result: 'AI tools are not available in the test harness', modelName: '' };
      }
      try {
        // Add contextUser to params if not provided
        const paramsWithUser = { ...params, contextUser: options.contextUser };
        const result = await util.ai.ExecutePrompt(paramsWithUser);
        
        if (debug && result.success) {
          console.log(`🤖 ExecutePrompt SUCCESS: Model="${result.modelName}"`);
        }
        
        return result;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        
        if (debug) {
          console.log(`❌ ExecutePrompt FAILED: ${errorMessage}`);
        }
        
        dataErrors.push(`AI ExecutePrompt error: ${errorMessage}`);
        
        return {
          success: false,
          result: errorMessage,
          modelName: ''
        };
      }
    });

    await page.exposeFunction('__mjEmbedText', async (params: SimpleEmbedTextParams) => {
      if (typeof util.ai?.EmbedText !== 'function') {
        unavailableUtilities.add('utilities.ai.EmbedText');
        throw new Error('AI tools are not available in the test harness');
      }
      try {
        // Add contextUser to params if not provided
        const paramsWithUser = { ...params, contextUser: options.contextUser };
        const result = await util.ai.EmbedText(paramsWithUser);
        
        if (debug) {
          const count = Array.isArray(result.result) 
            ? (Array.isArray(result.result[0]) ? result.result.length : 1)
            : 1;
          console.log(`🤖 EmbedText SUCCESS: Model="${result.modelName}" Count=${count} Dims=${result.vectorDimensions}`);
        }
        
        return result;
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        
        if (debug) {
          console.log(`❌ EmbedText FAILED: ${errorMessage}`);
        }
        
        dataErrors.push(`AI EmbedText error: ${errorMessage}`);
        throw error; // Re-throw for embeddings as they're critical
      }
    });

    if (isDisplaysTarget) {
      await page.exposeFunction('__mjViewsGetView', async (selector: SimpleViewSelector | string) => {
        if (!util.views?.GetView) return null;
        try {
          return await util.views.GetView(selector);
        } catch (error) {
          dataErrors.push(`Views GetView error: ${error instanceof Error ? error.message : String(error)}`);
          return null;
        }
      });

      await page.exposeFunction('__mjViewsListViewsForEntity', async (entityName: string) => {
        if (!util.views?.ListViewsForEntity) return [];
        try {
          return await util.views.ListViewsForEntity(entityName);
        } catch (error) {
          dataErrors.push(`Views ListViewsForEntity error: ${error instanceof Error ? error.message : String(error)}`);
          return [];
        }
      });

      await page.exposeFunction('__mjViewsSearchViews', async (queryOrParams: string | SimpleViewSearchParams) => {
        if (!util.views?.SearchViews) return [];
        try {
          return await util.views.SearchViews(queryOrParams);
        } catch (error) {
          dataErrors.push(`Views SearchViews error: ${error instanceof Error ? error.message : String(error)}`);
          return [];
        }
      });

      await page.exposeFunction('__mjViewsExecuteView', async (params: SimpleExecuteViewParams) => {
        const viewTarget = ResolveViewTarget({
          EntityName: params?.entityName,
          UserViewID: params?.viewId,
          UserViewName: params?.viewName,
        } as RunViewParams);
        const maxRows = ResolveDataCapMaxRows(params?.maxRows, viewCeiling);
        const startedAt = Date.now();
        const placeholder = StartDataAccessRecord(dataAccess, 'RunView', viewTarget, maxRows, startedAt);
        try {
          if (util.views?.ExecuteView) {
            const execResult = await util.views.ExecuteView({ ...params, maxRows: maxRows.applied });
            const hintedRunView = WithRowTypeHints(execResult.RunViewResult as RunViewResult, util.md?.Entities, {
              EntityName: params?.entityName ?? execResult.View?.Entity,
              ResultType: 'simple',
            });
            const record = BuildDataAccessRecord('RunView', viewTarget, execResult.RunViewResult as RunViewResult, maxRows, Date.now() - startedAt);
            SettleDataAccessRecord(placeholder, record);
            return { ...execResult, RunViewResult: hintedRunView };
          }
          if (util.rv?.RunView && params?.entityName) {
            const rvParams: RunViewParams = {
              EntityName: params.entityName,
              ExtraFilter: params.extraFilter ?? undefined,
              OrderBy: params.orderBy ?? undefined,
              Fields: params.fields,
              UserSearchString: params.userSearchString ?? undefined,
              MaxRows: maxRows.applied,
              StartRow: params.startRow,
              ResultType: 'simple',
            };
            const rvResult = await util.rv.RunView(rvParams, options.contextUser);
            const record = BuildDataAccessRecord('RunView', viewTarget, rvResult, maxRows, Date.now() - startedAt);
            SettleDataAccessRecord(placeholder, record);
            const hintedRunView = WithRowTypeHints(rvResult, util.md?.Entities, rvParams);
            return {
              View: null,
              RunViewResult: hintedRunView,
              TotalRowCount: rvResult.TotalRowCount ?? (rvResult.Results?.length ?? 0),
              EffectiveFilter: params.draftFilter ?? null,
            };
          }
          unavailableUtilities.add('utilities.views.ExecuteView');
          SettleDataAccessRecord(placeholder, {
            kind: 'RunView', ...viewTarget, rowsReturned: 0, capped: false,
            appliedMaxRows: maxRows.applied, requestedMaxRows: maxRows.requested,
            durationMs: Date.now() - startedAt, error: 'utilities.views.ExecuteView is not available',
          });
          return {
            View: null,
            RunViewResult: { Success: false, Results: [], ErrorMessage: 'utilities.views.ExecuteView is not available' },
            TotalRowCount: 0,
            EffectiveFilter: null,
          };
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          SettleDataAccessRecord(placeholder, {
            kind: 'RunView', ...viewTarget, rowsReturned: 0, capped: false,
            appliedMaxRows: maxRows.applied, requestedMaxRows: maxRows.requested,
            durationMs: Date.now() - startedAt, error: errorMessage,
          });
          dataErrors.push(`Views ExecuteView error: ${errorMessage}`);
          return {
            View: null,
            RunViewResult: { Success: false, Results: [], ErrorMessage: errorMessage },
            TotalRowCount: 0,
            EffectiveFilter: null,
          };
        }
      });

      await page.exposeFunction('__mjQueriesGetQuery', async (selector: SimpleQuerySelector | string) => {
        if (!util.queries?.GetQuery) return null;
        try {
          return await util.queries.GetQuery(selector);
        } catch (error) {
          dataErrors.push(`Queries GetQuery error: ${error instanceof Error ? error.message : String(error)}`);
          return null;
        }
      });

      await page.exposeFunction('__mjQueriesListQueries', async (params?: { categoryId?: string; categoryPath?: string; maxResults?: number }) => {
        if (!util.queries?.ListQueries) return [];
        try {
          return await util.queries.ListQueries(params);
        } catch (error) {
          dataErrors.push(`Queries ListQueries error: ${error instanceof Error ? error.message : String(error)}`);
          return [];
        }
      });

      await page.exposeFunction('__mjQueriesSearchQueries', async (queryOrParams: string | SimpleQuerySearchParams) => {
        if (!util.queries?.SearchQueries) return [];
        try {
          return await util.queries.SearchQueries(queryOrParams);
        } catch (error) {
          dataErrors.push(`Queries SearchQueries error: ${error instanceof Error ? error.message : String(error)}`);
          return [];
        }
      });

      await page.exposeFunction('__mjQueriesExecuteQuery', async (params: SimpleExecuteQueryParams) => {
        const queryIdentifier = ResolveQueryTarget({
          QueryID: params?.queryId,
          QueryName: params?.queryName,
          CategoryPath: params?.categoryPath,
        } as RunQueryParams);
        const maxRows = ResolveDataCapMaxRows(params?.maxRows, queryCeiling);
        const startedAt = Date.now();
        const placeholder = StartDataAccessRecord(dataAccess, 'RunQuery', queryIdentifier, maxRows, startedAt);
        try {
          if (util.queries?.ExecuteQuery) {
            const execResult = await util.queries.ExecuteQuery({ ...params, maxRows: maxRows.applied });
            const record = BuildDataAccessRecord('RunQuery', queryIdentifier, execResult.RunQueryResult as RunQueryResult, maxRows, Date.now() - startedAt);
            SettleDataAccessRecord(placeholder, record);
            return execResult;
          }
          if (util.rq?.RunQuery) {
            const rqParams: RunQueryParams = {
              QueryID: params?.queryId,
              QueryName: params?.queryName,
              CategoryPath: params?.categoryPath,
              Parameters: params?.parameters,
              MaxRows: maxRows.applied,
              StartRow: params?.startRow,
              CacheLocal: params?.cacheLocal,
            };
            const rqResult = await util.rq.RunQuery(rqParams, options.contextUser);
            const record = BuildDataAccessRecord('RunQuery', queryIdentifier, rqResult, maxRows, Date.now() - startedAt);
            SettleDataAccessRecord(placeholder, record);
            return {
              Query: null,
              RunQueryResult: rqResult,
              Schema: null,
              DisplayConfiguration: null,
              TotalRowCount: rqResult.TotalRowCount ?? (rqResult.Results?.length ?? 0),
            };
          }
          unavailableUtilities.add('utilities.queries.ExecuteQuery');
          SettleDataAccessRecord(placeholder, {
            kind: 'RunQuery', ...queryIdentifier, rowsReturned: 0, capped: false,
            appliedMaxRows: maxRows.applied, requestedMaxRows: maxRows.requested,
            durationMs: Date.now() - startedAt, error: 'utilities.queries.ExecuteQuery is not available',
          });
          return {
            Query: null,
            RunQueryResult: { Success: false, Results: [], ErrorMessage: 'utilities.queries.ExecuteQuery is not available' },
            Schema: null,
            DisplayConfiguration: null,
            TotalRowCount: 0,
          };
        } catch (error) {
          const errorMessage = error instanceof Error ? error.message : String(error);
          SettleDataAccessRecord(placeholder, {
            kind: 'RunQuery', ...queryIdentifier, rowsReturned: 0, capped: false,
            appliedMaxRows: maxRows.applied, requestedMaxRows: maxRows.requested,
            durationMs: Date.now() - startedAt, error: errorMessage,
          });
          dataErrors.push(`Queries ExecuteQuery error: ${errorMessage}`);
          return {
            Query: null,
            RunQueryResult: { Success: false, Results: [], ErrorMessage: errorMessage },
            Schema: null,
            DisplayConfiguration: null,
            TotalRowCount: 0,
          };
        }
      });

      // The page-side half of Explorer-shaped RunView rows (see row-type-shaping.ts). Injected by
      // source because it runs in the browser. Omitted in Target: 'legacy' to keep 6.2 raw rows.
      await page.evaluate(
        `window.__mjNormalizeRunViewResult = (${CreateRunViewResultNormalizer.toString()})(${JSON.stringify(ROW_TYPE_HINTS_KEY)});`
      );
    }

    // Make them available in utilities with the mock metadata
    await page.evaluate(({ isDisplays }: { isDisplays: boolean }) => {
      // Use the mock metadata for synchronous access
      const mockMd = (window as any).__mjMockMetadata || { Entities: [], CurrentUser: null };
      
      // Import SimpleVectorService for use in browser
      // Note: This will be available as part of the runtime bundle
      const VectorService = (window as any).MJReactRuntime?.SimpleVectorService || 
                           class { 
                             // Stub implementation if not available
                             CosineSimilarity(_a: number[], _b: number[]): number { return 0; }

                             /** @deprecated Use {@link CosineSimilarity}. */
                             cosineSimilarity(_a: number[], _b: number[]): number {
                               return this.CosineSimilarity(_a, _b);
                             }
                           };
      
      // Installed by the evaluate above in 'displays' mode; absent in 'legacy' (leaves 6.2 rows untouched).
      const normalizeViewResult: RunViewResultNormalizer =
        (window as Window & { __mjNormalizeRunViewResult?: RunViewResultNormalizer }).__mjNormalizeRunViewResult
        ?? ((_params, result) => result);

      const mjUtilities: Record<string, unknown> = {
        md: {
          // Use the mock metadata's Entities directly (synchronous)
          Entities: mockMd.Entities,
          entities: mockMd.Entities, // Support both cases
          CurrentUser: mockMd.CurrentUser,
          EntityByName: (name: string) => {
            return mockMd.Entities.find((e: any) => e.Name === name) || null;
          },
          // Keep async function for GetEntityObject for compatibility
          GetEntityObject: async (entityName: string) => 
            await (window as any).__mjGetEntityObject(entityName)
        },
        rv: {
          // Rows shaped as Explorer returns them in 'displays' mode; raw JSON in 'legacy' mode.
          RunView: async (params: RowTypeHintParams) =>
            normalizeViewResult(params, await (window as Window & Partial<RunViewBridge>).__mjRunView!(params)),
          RunViews: async (params: RowTypeHintParams[]) => {
            const results: HintedRunViewResult[] = await (window as Window & Partial<RunViewBridge>).__mjRunViews!(params);
            return Array.isArray(results)
              ? results.map((r, i) => normalizeViewResult(params?.[i], r))
              : results;
          }
        },
        rq: {
          RunQuery: async (params: any) => await (window as any).__mjRunQuery(params)
        },
        ai: {
          ExecutePrompt: async (params: any) => await (window as any).__mjExecutePrompt(params),
          EmbedText: async (params: any) => await (window as any).__mjEmbedText(params),
          VectorService: new VectorService()
        }
      };

      if (isDisplays) {
        const runtime = (window as any).MJReactRuntime;
        const viewsTransport = {
          GetView: async (selector: any) => await (window as any).__mjViewsGetView(selector),
          ListViewsForEntity: async (entityName: string) => await (window as any).__mjViewsListViewsForEntity(entityName),
          SearchViews: async (queryOrParams: any) => await (window as any).__mjViewsSearchViews(queryOrParams),
          ExecuteView: async (params: any) => {
            const res = await (window as any).__mjViewsExecuteView(params);
            if (res && res.RunViewResult) {
              return {
                ...res,
                RunViewResult: normalizeViewResult(
                  { EntityName: params?.entityName ?? res.View?.Entity, ResultType: 'simple' },
                  res.RunViewResult,
                ),
              };
            }
            return res;
          },
        };
        const queriesTransport = {
          GetQuery: async (selector: any) => await (window as any).__mjQueriesGetQuery(selector),
          ListQueries: async (params?: any) => await (window as any).__mjQueriesListQueries(params),
          SearchQueries: async (queryOrParams: any) => await (window as any).__mjQueriesSearchQueries(queryOrParams),
          ExecuteQuery: async (params: any) => await (window as any).__mjQueriesExecuteQuery(params),
        };
        mjUtilities['views'] = typeof runtime?.CreateViewingUtilities === 'function'
          ? runtime.CreateViewingUtilities(viewsTransport, mockMd.CurrentUser)
          : viewsTransport;
        mjUtilities['queries'] = typeof runtime?.CreateQueryingUtilities === 'function'
          ? runtime.CreateQueryingUtilities(queriesTransport)
          : queriesTransport;
      }

      (window as any).__mjUtilities = mjUtilities;
      
      // Update or create global Metadata mock (in case it wasn't created earlier)
      if (!(window as any).Metadata) {
        (window as any).Metadata = {
          Provider: mockMd
        };
        // Created global Metadata mock with Provider (late)
      } else {
        // Update the existing one to ensure it has the latest mock data
        (window as any).Metadata.Provider = mockMd; // global-provider-ok: test/demo harness, single-provider context
        // Updated existing Metadata.Provider with mock data
      }
    }, { isDisplays: isDisplaysTarget });

    // When waitForDataIdle is enabled, wrap data-fetching functions with tracking
    // counters so the harness can detect when all async data calls have completed.
    if (options.waitForDataIdle) {
      await page.evaluate(() => {
        const w = window as any;
        w.__testHarnessDataPending = 0;
        w.__testHarnessDataCallCount = 0;
        w.__testHarnessDataLastCompletedAt = 0;

        const utils = w.__mjUtilities;

        // Wrap a single async function with pending-call tracking
        function wrapWithTracking<T extends (...args: any[]) => Promise<any>>(fn: T): T {
          return (async (...args: any[]) => {
            w.__testHarnessDataPending++;
            w.__testHarnessDataCallCount++;
            try {
              return await fn(...args);
            } finally {
              w.__testHarnessDataPending--;
              w.__testHarnessDataLastCompletedAt = Date.now();
            }
          }) as unknown as T;
        }

        utils.rv.RunView = wrapWithTracking(utils.rv.RunView);
        utils.rv.RunViews = wrapWithTracking(utils.rv.RunViews);
        utils.rq.RunQuery = wrapWithTracking(utils.rq.RunQuery);
        if (utils.views?.ExecuteView) {
          utils.views.ExecuteView = wrapWithTracking(utils.views.ExecuteView);
        }
        if (utils.queries?.ExecuteQuery) {
          utils.queries.ExecuteQuery = wrapWithTracking(utils.queries.ExecuteQuery);
        }
      });
    }
  }

  /**
   * Dump debug information
   */
  private dumpDebugInfo(result: ComponentExecutionResult): void {
    console.log('\n📊 === Component Execution Results ===');
    console.log('Success:', result.success ? '✅' : '❌');
    console.log('Execution time:', result.executionTime + 'ms');
    console.log('Render count:', result.renderCount);
    
    if (result.errors && result.errors.length > 0) {
      console.log('\n❌ Errors:', result.errors.length);
      result.errors.forEach((err, i) => {
        console.log(`  ${i + 1}. ${err.message}`);
      });
    }
    
    if (result.warnings && result.warnings.length > 0) {
      console.log('\n⚠️ Warnings:', result.warnings.length);
      result.warnings.forEach((warn, i) => {
        console.log(`  ${i + 1}. ${warn.message}`);
      });
    }
    
    
    console.log('\n========================================\n');
  }
}