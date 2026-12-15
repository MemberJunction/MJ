import { Directive, EventEmitter, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { CompositeKey, LogError } from '@memberjunction/core';
import { MJDashboardEntityExtended, ResourceData } from '@memberjunction/core-entities';
import { BaseResourceComponent } from './base-resource-component';

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface DashboardConfig {
  dashboard: MJDashboardEntityExtended;
  userState?: any;
}

/** Payload of {@link BaseDashboard.OpenEntityRecord}. */
export interface DashboardOpenEntityRecordEvent {
  EntityName: string;
  RecordPKey: CompositeKey;
}

/**
 * An `EventEmitter` for an output that a host is expected to handle, but that some hosts never
 * subscribe to (MJ#7083). When nobody is subscribed at emit time, `emit` runs `whenUnobserved`
 * instead of dropping the value — an RxJS Subject with no observers would discard it silently.
 *
 * Whether a host listens is decided per emit (`Subject.observed`), so a host that subscribes late,
 * or unsubscribes when its view is destroyed, is handled correctly. A template binding
 * `(Output)="..."` and an imperative `.subscribe(...)` both count as a host.
 */
class HostOptionalEventEmitter<T> extends EventEmitter<T> {
  constructor(private readonly whenUnobserved: (value: T | undefined) => void) {
    super();
  }

  override emit(value?: T): void {
    if (this.observed) {
      super.emit(value);
    } else {
      this.whenUnobserved(value);
    }
  }
}

/**
 * Make the base class a directive so we can use Angular functionality and sub-classes can be @Component
 */
@Directive()
export abstract class BaseDashboard extends BaseResourceComponent implements OnInit, OnDestroy {
  /**
   * Set or change the dashboard configuration. Changing this property will NOT cause the dashboard to reload. Call Refresh() to do that.
   */
  @Input() set Config(value: DashboardConfig) {
    this._config = value;
  }

  get Config(): DashboardConfig | null {
    return this._config;
  }

  /**
   * Subclasses can emit anytime an error occurs.  
   */
  @Output() Error = new EventEmitter<Error>();

  /**
   * Subclasses should emit this event anytime their internal state changes in a way that they'd like to persist.
   *
   * Only a host that knows the dashboard's `MJ: Dashboards` record can persist it (DashboardResource
   * does). When no host is subscribed — e.g. a dashboard opened from a `Custom` application nav item —
   * the state is not persisted, and the first such emit logs a console warning instead of failing silently.
   */
  @Output() UserStateChanged: EventEmitter<any> = new HostOptionalEventEmitter(
    this.whenNoHost(() => this.warnUnhandledOutputOnce('UserStateChanged', 'the user state is not persisted in this host')),
  );

  /**
   * Subclasses can emit this event anytime they want to communicate with the container to let it know that something has happened of significance.
   *
   * When no host is subscribed, the first such emit logs a console warning instead of being dropped silently (see MJ#4354).
   */
  @Output() Interaction: EventEmitter<any> = new HostOptionalEventEmitter(
    this.whenNoHost(() => this.warnUnhandledOutputOnce('Interaction', 'no container handles the interaction (see MJ#4354)')),
  );

  /**
   * Subclasses can emit this event anytime they want to open a record within a particular entity.
   *
   * A host that subscribes (DashboardResource, or a wrapper binding `(OpenEntityRecord)`) handles it
   * and the dashboard does nothing more. When no host is subscribed at emit time — e.g. a dashboard
   * opened directly from a `Custom` application nav item, whose shell host wires no dashboard outputs
   * (MJ#7083) — the dashboard opens the record itself through NavigationService.
   */
  @Output() OpenEntityRecord: EventEmitter<DashboardOpenEntityRecordEvent> = new HostOptionalEventEmitter<DashboardOpenEntityRecordEvent>(
    this.whenNoHost((event) => this.openEntityRecordWithoutHost(event)),
  );
  // The three outputs above are typed as plain EventEmitter on purpose: an inferred
  // HostOptionalEventEmitter type would leak this file-local class into the published .d.ts and
  // stop subclasses and test stubs from assigning a plain EventEmitter (TS2741).

  protected _config: DashboardConfig | null = null;

  /**
   * True once ngOnDestroy has run. A destroyed dashboard (a closed tab) runs no no-host default: its
   * host unsubscribed when the view was destroyed, so a late emit — an async callback, or a debounced
   * emit that flushes when a subject completes in ngOnDestroy — would otherwise navigate or warn.
   * Relies on subclasses calling super.ngOnDestroy(), which BaseResourceComponent already requires.
   */
  private destroyed = false;

  /** Outputs already warned about on this instance, so an unhandled output warns once, not per emit. */
  private readonly warnedUnhandledOutputs = new Set<string>();

  async ngOnInit() {
    super.ngOnInit();
    // initDashboard() runs before loadData() and can throw too, so BOTH are inside the guard — a
    // failure in either still reaches NotifyLoadComplete() (see runGuardedLoad).
    await this.runGuardedLoad(async () => {
      this.initDashboard();
      await this.loadData();
    });
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    super.ngOnDestroy();
  }

  /** Wraps a no-host default so it does nothing once the dashboard is destroyed (see {@link destroyed}). */
  private whenNoHost<T>(handler: (value: T | undefined) => void): (value: T | undefined) => void {
    return (value) => {
      if (!this.destroyed) {
        handler(value);
      }
    };
  }

  /**
   * The no-host default for {@link OpenEntityRecord}. An incomplete payload is reported, not
   * navigated: a blank EntityName has no form, and an empty key would open a new-record tab.
   */
  private openEntityRecordWithoutHost(event: DashboardOpenEntityRecordEvent | undefined): void {
    if (!event?.EntityName?.trim() || !event.RecordPKey?.HasValue) {
      LogError(
        `${this.constructor.name}: OpenEntityRecord was emitted without an EntityName and a non-empty RecordPKey, so no record was opened.`,
        undefined,
        event,
      );
      return;
    }
    this.navigationService.OpenEntityRecord(event.EntityName, event.RecordPKey);
  }

  private warnUnhandledOutputOnce(outputName: string, consequence: string): void {
    if (this.warnedUnhandledOutputs.has(outputName)) {
      return;
    }
    this.warnedUnhandledOutputs.add(outputName);
    console.warn(`${this.constructor.name} emitted ${outputName}, but no host subscribed to it: ${consequence}.`);
  }

  /**
   * This method will result in the dashboard being reloaded.
   *
   * NOTE — this promise does NOT reject when the reload fails. A load error is caught, logged via
   * `LogError` and surfaced on the {@link Error} output (see {@link runGuardedLoad}), and the
   * promise then RESOLVES. That is deliberate: callers invoke `Refresh()` fire-and-forget (the
   * container does), so rejecting here would produce an unhandled rejection rather than reaching
   * anyone. If you need to know whether a refresh succeeded, subscribe to {@link Error} — do not
   * rely on `await Refresh()` throwing.
   */
  public async Refresh(): Promise<void> {
    await this.runGuardedLoad(() => this.loadData());
  }

  /**
   * Runs a load phase (initial mount or Refresh) with the GUARANTEE that {@link NotifyLoadComplete}
   * always fires — even if the work throws. The Explorer shell's loading screen blocks on that
   * signal, so without this guard one dashboard's uncaught `initDashboard()`/`loadData()` error
   * (e.g. an in-flight query rejecting while MJAPI restarts) would hang the entire shell forever on
   * a direct/deep-link load. On error we log it and emit the {@link Error} output so the subclass or
   * container can render its own error state; the loading screen still clears either way.
   */
  private async runGuardedLoad(work: () => void | Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      LogError(error);
      this.Error.emit(error);
    } finally {
      this.NotifyLoadComplete();
    }
  }

  private _visible: boolean = false;
  /**
   * This method can be used by a container to let the dashboard know that it is being opened/closed. Base class just sets a flag.
   */
  public SetVisible(visible: boolean): void {
    this._visible = visible;
  }

  /**
   * Subclasses can override this method to perform any initialization they need. This method only runs once when the dashboard is created.
   */
  protected abstract initDashboard(): void;

  /**
   * Subclasses should override this method to load their data. This method is called when the dashboard is created and when Refresh() is called.
   */
  protected abstract loadData(): void;

  /**
   * Sub-classes can override this to provide a custom icon class
   * @param data 
   * @returns 
   */
  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return "";
  }
} 