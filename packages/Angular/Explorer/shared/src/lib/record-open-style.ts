/**
 * Record-open style — how Explorer treats records opened from within apps.
 *
 * - 'records' (DEFAULT): records are a GLOBAL surface. Opening a record keeps
 *   you in the app you're standing in (assigned there, no Home reassignment),
 *   always opens as its own tab (re-open focuses the existing one), and the
 *   shell renders a persistent count-badged "Records" pill in the header nav
 *   plus a record-only tab strip while a record is being viewed. The
 *   invariant: any open record is at most 2 clicks away from anywhere — the
 *   pill resumes the last-viewed record (1 click), the strip reaches the rest.
 * - 'classic': the previous behavior — record opens are reassigned to the
 *   Home app (which surfaces them as dynamic nav items) and multi-tab UI is
 *   the Golden Layout header. Downstream escape hatch, not the product
 *   direction.
 *
 * The value is resolved from the `Shell.RecordOpen.Style` instance config by
 * the shell (see ShellComponent.chromeFlags) and pushed here so that
 * NavigationService — which runs in this package, below the shell — forks on
 * the same value. Module-level state (not a service) because the style is a
 * per-deployment constant, not per-component state.
 */
import { GetGlobalObjectStore } from '@memberjunction/global';

export type RecordOpenStyle = 'records' | 'classic';

/**
 * The workspace tab resourceType identifying entity-record tabs — the tabs
 * the records-style model routes into the separate records layout region.
 * ALWAYS compare through this constant: a typo'd literal would silently leak
 * record tabs into the wrong layout with no compile error.
 */
export const RECORDS_RESOURCE_TYPE = 'Records';

/** Query param that opens a record in the CodeGen standard form (MJ#4755). Value: 'standard'. */
export const FORM_MODE_QUERY_PARAM = 'form';

/** Reads FORM_MODE_QUERY_PARAM; returns 'standard' only for that exact (case-insensitive) value. */
export function ReadStandardFormQuery(
  queryParams: { [key: string]: string | string[] | undefined | null }
): 'standard' | undefined {
  const raw = queryParams[FORM_MODE_QUERY_PARAM];
  const value = Array.isArray(raw) ? raw[0] : raw;
  return value?.trim().toLowerCase() === 'standard' ? 'standard' : undefined;
}

/**
 * A record tab's `queryParams`, built from its URL by the record routes
 * (MJ#4755): `{ form: 'standard' }` for a `?form=standard` link, otherwise
 * explicitly `undefined`. The key is present either way ON PURPOSE —
 * WorkspaceStateManager.OpenTab merges the request config over an already-open
 * tab, so a plain record URL must clear a standard-mode tab's param: the URL is
 * the source of truth, and the mounted record follows via OnQueryParamsChanged
 * (the same rule the shell applies on back/forward). Only `form` rides here;
 * NewRecordValues has its own channel.
 */
export function RecordTabQueryParams(
  queryParams: { [key: string]: string | string[] | undefined | null }
): { queryParams: Record<string, string> | undefined } {
  return { queryParams: ReadStandardFormQuery(queryParams) ? { [FORM_MODE_QUERY_PARAM]: 'standard' } : undefined };
}

/** True when a workspace tab's configuration marks it as an entity-record tab */
export function IsRecordsTabConfiguration(configuration: Record<string, unknown> | undefined | null): boolean {
  return configuration?.['resourceType'] === RECORDS_RESOURCE_TYPE;
}

/**
 * Tab-configuration key marking a record tab the user has promoted ("docked")
 * out of the records region into the MAIN workspace layout ("Move to
 * Workspace"). Persisted with the tab configuration. ALWAYS read through
 * IsRecordDockedToWorkspace.
 */
export const RECORD_DOCKED_TO_WORKSPACE_KEY = 'recordDockedToWorkspace';

/** True when a record tab has been promoted into the main workspace layout */
export function IsRecordDockedToWorkspace(configuration: Record<string, unknown> | undefined | null): boolean {
  return configuration?.[RECORD_DOCKED_TO_WORKSPACE_KEY] === true;
}

/**
 * True when a tab LIVES in the records region: it is a record tab that has
 * NOT been docked to the workspace. This is the REGION-MEMBERSHIP predicate —
 * layout routing, region visibility, the Records pill, and the shell's
 * app-flip guard all fork on it. Record IDENTITY checks (open dedup,
 * record→record origin capture, SwitchToApp's "never land on a record"
 * filter) must keep using IsRecordsTabConfiguration: a docked record is
 * still a record, it just lives in the main layout.
 */
export function IsRecordsRegionTab(configuration: Record<string, unknown> | undefined | null): boolean {
  return IsRecordsTabConfiguration(configuration) && !IsRecordDockedToWorkspace(configuration);
}

/**
 * Where the user was standing when a record was opened — captured by
 * NavigationService.OpenEntityRecord into the record tab's configuration.
 * Powers the origin crumb in the records region ("← App › Page"), which takes
 * the user straight back to that page. Origin is PROVENANCE, not location:
 * records are a global surface with no canonical parent, so this trail is a
 * convenience affordance ("return to where I came from"), never an ancestry
 * claim. All fields optional because capture is best-effort (e.g. no active
 * app at open time, or the source tab has since been closed).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RecordSourceContext {
  sourceAppId?: string;
  sourceAppName?: string;
  /** Display title of the source tab at capture (what the user saw) */
  sourceNavLabel?: string;
  /**
   * Canonical nav-item identity of the source tab (its configuration
   * `navItemName`). Titles MUTATE — dashboards rename their tab as the user
   * drills (Data Explorer sets it to the selected entity) — so identity
   * checks and nav re-resolution use THIS; the label is display-only.
   * Absent for dynamic nav items, which never get navItemName stamped.
   */
  sourceNavItemName?: string;
  /** The exact workspace tab the user was on — highest-fidelity return target */
  sourceTabId?: string;
  /**
   * Display label for NON-TAB origins (overlays, dialogs, agent actions —
   * e.g. 'Conversation', 'Search'). When present, the crumb renders this
   * label instead of "App › Page". Surfaces that aren't workspace tabs MUST
   * set this (via NavigationOptions.recordSource) instead of letting
   * captureSourceContext blame whatever tab sits behind the overlay.
   */
  sourceLabel?: string;
  /** Query params to apply when returning via the app + nav-label fallback */
  sourceQueryParams?: Record<string, string>;
  /**
   * Set when the record was opened from INSIDE another record (Matt's
   * record→record call, 2026-07-28: the crumb points at the PARENT record).
   * Identity — not the tab id — is what the return path verifies and, when
   * the parent's tab has been closed, re-opens.
   */
  sourceRecordEntity?: string;
  sourceRecordId?: string;
  /**
   * The PARENT record's own origin, carried forward so a return can restore
   * it instead of recapturing.
   *
   * Without this the crumb ping-pongs. Under the preview-tab model an
   * in-record link CONSUMES the parent's tab, so by the time the user clicks
   * the crumb back, the parent's tab no longer holds the parent — the
   * reactivate-the-tab fast path in ReturnToRecordSource misses and it
   * re-opens the parent, capturing wherever the user is standing (the CHILD)
   * as the new origin. The two records then point at each other and the
   * entry point ("Data Explorer › Data") is lost for good.
   *
   * Nesting makes this unwind at any depth: Data › A › B › C returns to B
   * carrying A, then to A carrying Data. Truncated at
   * {@link MAX_RECORD_ORIGIN_DEPTH} — it rides in the tab configuration and
   * is persisted with the workspace.
   */
  sourceParentOrigin?: RecordSourceContext;
}

/**
 * How many ancestors a record origin chain keeps. Deep enough for real
 * drill-downs, shallow enough that the persisted workspace config stays small.
 */
export const MAX_RECORD_ORIGIN_DEPTH = 5;

/** Drop ancestors beyond MAX_RECORD_ORIGIN_DEPTH so the chain cannot grow without bound. */
export function TruncateRecordOriginChain(
  origin: RecordSourceContext | null | undefined,
  depth: number = MAX_RECORD_ORIGIN_DEPTH
): RecordSourceContext | undefined {
  if (!origin) {
    return undefined;
  }
  if (depth <= 1) {
    const { sourceParentOrigin: _dropped, ...rest } = origin;
    return rest;
  }
  const parent = TruncateRecordOriginChain(origin.sourceParentOrigin, depth - 1);
  return parent ? { ...origin, sourceParentOrigin: parent } : { ...origin, sourceParentOrigin: undefined };
}

/** True when the origin has somewhere to GO back to (crumb is clickable) */
export function RecordSourceHasReturnTarget(origin: RecordSourceContext | null): boolean {
  return !!(origin && (origin.sourceTabId || origin.sourceAppId));
}

/**
 * Extract the source context from a record tab's configuration. Returns null
 * when there is no usable origin (no sourceAppId), so callers can gate the
 * crumb UI on a single truthiness check.
 */
export function GetRecordSourceContext(configuration: Record<string, unknown> | undefined | null): RecordSourceContext | null {
  const readString = (key: string): string | undefined => {
    const value = configuration?.[key];
    return typeof value === 'string' && value.length > 0 ? value : undefined;
  };
  const appId = readString('sourceAppId');
  const label = readString('sourceLabel');
  if (!appId && !label) {
    return null;
  }
  const context: RecordSourceContext = {
    sourceAppId: appId,
    sourceAppName: readString('sourceAppName'),
    sourceNavLabel: readString('sourceNavLabel'),
    sourceNavItemName: readString('sourceNavItemName'),
    sourceTabId: readString('sourceTabId'),
    sourceLabel: label,
    sourceRecordEntity: readString('sourceRecordEntity'),
    sourceRecordId: readString('sourceRecordId')
  };
  // The ancestor chain round-trips as a nested object on the same
  // configuration bag, so recurse through the same reader.
  const rawParent = configuration?.['sourceParentOrigin'];
  if (rawParent && typeof rawParent === 'object' && !Array.isArray(rawParent)) {
    const parent = GetRecordSourceContext(rawParent as Record<string, unknown>);
    if (parent) {
      context.sourceParentOrigin = parent;
    }
  }
  const rawParams = configuration?.['sourceQueryParams'];
  if (rawParams && typeof rawParams === 'object' && !Array.isArray(rawParams)) {
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(rawParams as Record<string, unknown>)) {
      if (typeof value === 'string') {
        params[key] = value;
      }
    }
    if (Object.keys(params).length > 0) {
      context.sourceQueryParams = params;
    }
  }
  return context;
}

/**
 * The resolved style lives in the GLOBAL OBJECT STORE, not a module-level
 * variable: ESBuild/Vite code-splitting can duplicate this module across
 * chunks, and a lazy chunk's copy would silently keep the default while the
 * shell wrote 'classic' into another copy — the exact split-brain the
 * BaseSingleton rule exists to prevent. The store guarantees one value per
 * page regardless of how many module copies load.
 */
const RECORD_OPEN_STYLE_STORE_KEY = '__mj_record_open_style';

function styleStore(): Record<string, RecordOpenStyle | undefined> {
  return GetGlobalObjectStore() as Record<string, RecordOpenStyle | undefined>;
}

/** Set by the shell once instance config resolves. Idempotent. */
export function SetRecordOpenStyle(style: RecordOpenStyle): void {
  styleStore()[RECORD_OPEN_STYLE_STORE_KEY] = style;
}

/** The deployment's record-open style ('records' unless configured 'classic') */
export function GetRecordOpenStyle(): RecordOpenStyle {
  return styleStore()[RECORD_OPEN_STYLE_STORE_KEY] ?? 'records';
}

/** True when records-as-tabs is active (the 'records' style) */
export function IsRecordTabsStyle(): boolean {
  return GetRecordOpenStyle() === 'records';
}
