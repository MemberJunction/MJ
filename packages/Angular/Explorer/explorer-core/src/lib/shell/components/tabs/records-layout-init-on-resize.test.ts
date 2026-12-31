/**
 * The records Golden Layout must initialize as soon as its container gets a size (MJ#7515).
 *
 * Init is refused while the records container is missing or 0-high (GL would bake a 0x0 size into
 * every stack). The refusal used to schedule only five 50 ms retries, so a container that stayed
 * 0x0 for longer than ~250 ms (a host app's global `.hidden { display: none }` matching the shell's
 * loading class did this for ~260-440 ms) left GL unbuilt forever: the "Records N" pill with no
 * strip and no content. These specs pin the event-driven replacement: a ResizeObserver on the
 * container drives init whenever the container first gets a size, however late, and is released
 * once GL is built or the component is destroyed.
 *
 * Node preset, component reached via Object.create — same approach as records-tab-reload.test.ts.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@angular/core', () => ({
  Component: () => (target: Function) => target,
  ViewChild: () => () => undefined,
  Input: () => () => undefined,
  Output: () => () => undefined,
  HostListener: () => () => undefined,
  EventEmitter: class { emit() {} },
  ElementRef: class {},
  ApplicationRef: class {},
  EnvironmentInjector: class {},
  ChangeDetectorRef: class {},
  ComponentRef: class {},
  ViewEncapsulation: { None: 0 },
  runInInjectionContext: vi.fn(),
  createComponent: vi.fn(),
  inject: vi.fn(() => ({})),
}));

vi.mock('@memberjunction/ng-auth-services', () => ({ DesktopBridgeService: class {} }));
vi.mock('@memberjunction/ng-base-application', () => ({
  GoldenLayoutManager: class {},
  WorkspaceStateManager: class {},
  ApplicationManager: class {},
  FlattenLayoutToSingleStack: vi.fn(),
}));
vi.mock('@memberjunction/global', () => ({ MJGlobal: { Instance: { ClassFactory: {} } } }));
vi.mock('@memberjunction/ng-shared', () => ({
  BaseResourceComponent: class {},
  HomeAppPinService: class {},
  NavigationService: class {},
  ExplorerBreakpointService: class {},
  IsRecordTabsStyle: vi.fn(() => true),
  IsRecordsTabConfiguration: vi.fn(() => true),
  IsRecordsRegionTab: vi.fn(() => true),
  IsRecordDockedToWorkspace: vi.fn(() => false),
  RECORD_DOCKED_TO_WORKSPACE_KEY: 'recordDockedToWorkspace',
  GetRecordSourceContext: vi.fn(() => null),
  SafeDetectChanges: vi.fn(),
  ResolveRecordTypeIcon: vi.fn(() => ''),
}));
vi.mock('@memberjunction/core-entities', () => ({
  ResourceData: class {},
  MJResourceTypeEntity: class {},
  ResourcePermissionEngine: { Instance: {} },
}));
vi.mock('@memberjunction/core', () => ({
  BaseEntity: class {},
  Metadata: class {},
  LogError: vi.fn(),
}));
vi.mock('@memberjunction/ng-notifications', () => ({ MJNotificationService: class {} }));
vi.mock('@memberjunction/ng-base-types', () => ({ BaseAngularComponent: class {} }));
vi.mock('../record-open/record-origin-crumb.component', () => ({ RecordOriginCrumbComponent: class {} }));
vi.mock('../record-open/record-switcher.service', () => ({ RecordSwitcherService: class {} }));
vi.mock('../record-open/record-switcher-sheet.component', () => ({}));
vi.mock('./component-cache-manager', () => ({ ComponentCacheManager: class {} }));

import { TabContainerComponent } from './tab-container.component';

/** A ResizeObserver double: records what it observes and lets a spec deliver a resize. */
class FakeResizeObserver {
  static Instances: FakeResizeObserver[] = [];
  Observed = new Set<Element>();
  Disconnected = false;
  constructor(private readonly callback: () => void) {
    FakeResizeObserver.Instances.push(this);
  }
  observe(target: Element): void { this.Observed.add(target); }
  unobserve(target: Element): void { this.Observed.delete(target); }
  disconnect(): void { this.Observed.clear(); this.Disconnected = true; }
  /** Deliver a resize to this observer, as the browser would after layout. */
  Fire(): void { if (this.Observed.size > 0) this.callback(); }
}

/** Deliver a resize to every live observer watching `target`. */
function resize(target: Element): void {
  FakeResizeObserver.Instances.filter(o => o.Observed.has(target)).forEach(o => o.Fire());
}

/** The records container: its size is what init checks. Width follows height unless given. */
function container(height: number, width?: number): { el: Element; setHeight(h: number): void; setWidth(w: number): void } {
  let h = height;
  let w = width;
  const el = { getBoundingClientRect: () => ({ height: h, width: w ?? (h > 0 ? 1200 : 0) }) } as unknown as Element;
  return { el, setHeight: (next: number) => { h = next; }, setWidth: (next: number) => { w = next; } };
}

const RECORD_TAB = {
  id: 'rec-1',
  applicationId: 'app-1',
  title: 'Users - u1',
  resourceRecordId: 'u1',
  isPinned: false,
  sequence: 0,
  configuration: { resourceType: 'Records', Entity: 'MJ: Users', recordId: 'u1' },
};
const CONFIG = { tabs: [RECORD_TAB], activeTabId: RECORD_TAB.id };
type Config = { tabs: (typeof RECORD_TAB)[]; activeTabId: string | null };

interface Harness {
  component: TabContainerComponent;
  internals: Record<string, unknown>;
  initialize: ReturnType<typeof vi.fn>;
  destroy: ReturnType<typeof vi.fn>;
  /** The workspace configuration the component reads; a spec may swap it. */
  config: Config;
}

/** A records-style tab container whose only workspace tab is a record (the deep-link case). */
function createHarness(): Harness {
  const component = Object.create(TabContainerComponent.prototype) as TabContainerComponent;
  const internals = component as unknown as Record<string, unknown>;
  const initialize = vi.fn();
  const destroy = vi.fn();
  // Object.create skips field initializers, so the state a constructed component owns is set here.
  internals['recordsLayoutInitialized'] = false;
  internals['ShowRecordsRegion'] = false;
  internals['mobileRecordsActive'] = false;
  internals['recordsCreatingTabs'] = false;
  internals['recordsRebuilding'] = false;
  internals['recordsInitWatch'] = null;
  internals['isDestroyed'] = false;
  internals['pendingRecordShows'] = new Set<string>();
  internals['subscriptions'] = [];
  internals['originCrumbRefs'] = new Map();
  internals['componentRefs'] = new Map();
  internals['queuedTabLoads'] = new Map();
  internals['cdr'] = {};
  internals['recordsLayoutManager'] = {
    Initialize: initialize,
    Destroy: destroy,
    LoadLayout: vi.fn(() => false),
    GetAllTabIds: vi.fn(() => []),
    FocusTab: vi.fn(),
  };
  internals['workspaceManager'] = { GetConfiguration: () => harness.config };
  internals['isRecordTab'] = () => true;
  internals['createRecordsRegionTab'] = vi.fn();
  internals['syncRecordsTabs'] = vi.fn();
  internals['flushPendingRecordShows'] = vi.fn();
  internals['focusRecordsTab'] = vi.fn();
  internals['reloadBlankActiveRecordTab'] = vi.fn();
  internals['cleanupSingleResourceComponent'] = vi.fn();
  internals['cacheManager'] = { clearCache: vi.fn() };
  internals['updateRecordSurfaceState'] = vi.fn();
  const harness: Harness = { component, internals, initialize, destroy, config: CONFIG };
  return harness;
}

/** Run the sync pass the workspace-configuration subscription runs. */
function sync(h: Harness): void {
  (h.internals['syncRecordsRegion'] as (c: Config) => void).call(h.component, h.config);
}

/** Observers still watching `target`. */
function watchers(target: Element): FakeResizeObserver[] {
  return FakeResizeObserver.Instances.filter(o => o.Observed.has(target));
}

describe('records layout init waits for the container to get a size (MJ#7515)', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeResizeObserver.Instances = [];
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('initializes when a container that stayed 0-high for longer than the old retry window gets a size', () => {
    const h = createHarness();
    const box = container(0);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;

    sync(h);
    // The shell stays display:none for ~440 ms in the measured trace — well past 5 x 50 ms.
    vi.advanceTimersByTime(600);
    expect(h.initialize).not.toHaveBeenCalled();

    box.setHeight(883);
    resize(box.el);

    expect(h.initialize).toHaveBeenCalledTimes(1);
    expect(h.initialize).toHaveBeenCalledWith(box.el, { HideHeaders: false });
  });

  it('initializes when the container element appears after the first sync refused a missing container', () => {
    const h = createHarness();
    sync(h);
    vi.advanceTimersByTime(600);
    expect(h.initialize).not.toHaveBeenCalled();

    const box = container(883);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;
    resize(box.el); // a ResizeObserver reports a sized element once, right after observe()

    expect(h.initialize).toHaveBeenCalledTimes(1);
  });

  it('never initializes inside a container that is still 0-high', () => {
    const h = createHarness();
    const box = container(0);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;

    sync(h);
    resize(box.el);
    vi.advanceTimersByTime(600);

    expect(h.initialize).not.toHaveBeenCalled();
  });

  it('stops watching the container once the records layout is built', () => {
    const h = createHarness();
    const box = container(0);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;
    sync(h);
    box.setHeight(883);
    resize(box.el);

    expect(FakeResizeObserver.Instances.length).toBeGreaterThan(0);
    expect(FakeResizeObserver.Instances.every(o => o.Observed.size === 0)).toBe(true);
    resize(box.el);
    expect(h.initialize).toHaveBeenCalledTimes(1);
  });

  it('releases the observer when the component is destroyed before the container gets a size', () => {
    const h = createHarness();
    const box = container(0);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;
    sync(h);
    expect(FakeResizeObserver.Instances.some(o => o.Observed.has(box.el))).toBe(true);

    h.component.ngOnDestroy();

    expect(FakeResizeObserver.Instances.every(o => o.Observed.size === 0)).toBe(true);
    box.setHeight(883);
    resize(box.el);
    expect(h.initialize).not.toHaveBeenCalled();
  });

  // ---- review of MJ#7517 ----

  it('watches the container again when a breakpoint rebuild finds it 0-high (the refusal path, not the setter)', () => {
    const h = createHarness();
    const box = container(883);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;
    sync(h);
    expect(h.initialize).toHaveBeenCalledTimes(1);
    expect(watchers(box.el)).toHaveLength(0);

    // A breakpoint rebuild tears GL down on the SAME element: the @ViewChild setter does not run again.
    h.internals['recordsLayoutInitialized'] = false;
    box.setHeight(0);
    sync(h);
    expect(h.initialize).toHaveBeenCalledTimes(1);

    box.setHeight(883);
    resize(box.el);
    expect(h.initialize).toHaveBeenCalledTimes(2);
  });

  it('never initializes inside a container that has a height but no width', () => {
    const h = createHarness();
    const box = container(883, 0);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;

    sync(h);
    resize(box.el);
    expect(h.initialize).not.toHaveBeenCalled();

    box.setWidth(1200);
    resize(box.el);
    expect(h.initialize).toHaveBeenCalledTimes(1);
  });

  it('does not throw where ResizeObserver does not exist (SSR, a bare Node test)', () => {
    vi.stubGlobal('ResizeObserver', undefined);
    const h = createHarness();
    const box = container(0);

    expect(() => { h.component.RecordsGlContainer = { nativeElement: box.el } as never; }).not.toThrow();
    expect(() => sync(h)).not.toThrow();
    expect(h.initialize).not.toHaveBeenCalled();
  });

  it('does not watch the container while the workspace has no record tabs', () => {
    const h = createHarness();
    h.config = { tabs: [], activeTabId: null };
    const box = container(883);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;

    expect(watchers(box.el)).toHaveLength(0);
  });

  it('stops watching when a resize finds the last record tab closed', () => {
    const h = createHarness();
    const box = container(0);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;
    sync(h);
    expect(watchers(box.el)).toHaveLength(1);

    h.config = { tabs: [], activeTabId: null };
    resize(box.el);

    expect(watchers(box.el)).toHaveLength(0);
  });

  it('logs a failing init from a resize instead of throwing out of the observer, and keeps watching', async () => {
    const { LogError } = await import('@memberjunction/core');
    const h = createHarness();
    h.initialize.mockImplementationOnce(() => { throw new Error('GL init failed'); });
    const box = container(0);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;
    sync(h);

    box.setHeight(883);
    expect(() => resize(box.el)).not.toThrow();
    expect(LogError).toHaveBeenCalled();
    expect(watchers(box.el)).toHaveLength(1);

    resize(box.el);
    expect(h.initialize).toHaveBeenCalledTimes(2);
  });

  it('moves the watch to a new container element and drops it when the container goes away', () => {
    const h = createHarness();
    const first = container(0);
    const second = container(0);
    h.component.RecordsGlContainer = { nativeElement: first.el } as never;
    expect(watchers(first.el)).toHaveLength(1);

    h.component.RecordsGlContainer = { nativeElement: second.el } as never;
    expect(watchers(first.el)).toHaveLength(0);
    expect(watchers(second.el)).toHaveLength(1);

    h.component.RecordsGlContainer = undefined;
    expect(watchers(second.el)).toHaveLength(0);
    expect(h.internals['recordsInitWatch']).toBeNull();
  });

  it('refreshes the mobile record bar state when a resize runs the sync', () => {
    const h = createHarness();
    const box = container(0);
    h.component.RecordsGlContainer = { nativeElement: box.el } as never;

    box.setHeight(883);
    resize(box.el);

    expect(h.internals['updateRecordSurfaceState']).toHaveBeenCalledWith(h.config);
  });
});
