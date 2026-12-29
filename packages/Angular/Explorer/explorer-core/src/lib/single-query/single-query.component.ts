import type { QueryParameterValues } from '@memberjunction/ng-query-viewer';
import { Component, EventEmitter, Input, OnInit, Output, inject } from '@angular/core';
import { NavigationService, type DrilldownNavigateRequest } from '@memberjunction/ng-shared';
import { RunQueryResult } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';

@Component({
  standalone: false,
  selector: 'mj-single-query',
  templateUrl: './single-query.component.html',
  styleUrls: ['./single-query.component.css']
})
export class SingleQueryComponent extends BaseAngularComponent implements OnInit {
  @Input() QueryId!: string;
  /** Optional bound parameter values (e.g. from drill-down navigation) forwarded as `MappedParameters`. */
  private _parameters: Record<string, unknown> | null = null;
  private _mappedParametersForViewer: QueryParameterValues | null = null;

  @Input()
  set Parameters(value: Record<string, unknown> | null) {
    this._parameters = value;
    if (!value) {
      this._mappedParametersForViewer = null;
      return;
    }
    const out: QueryParameterValues = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === null || v === undefined) {
        out[k] = null;
      } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v instanceof Date) {
        out[k] = v;
      } else if (Array.isArray(v)) {
        out[k] = v.map((item) => String(item));
      } else {
        out[k] = String(v);
      }
    }
    this._mappedParametersForViewer = out;
  }
  get Parameters(): Record<string, unknown> | null {
    return this._parameters;
  }

  public get MappedParametersForViewer(): QueryParameterValues | null {
    return this._mappedParametersForViewer;
  }

  /** @deprecated Use {@link QueryId}. */
  @Input() set queryId(value: string) {
    this.QueryId = value;
  }
  /** @deprecated Use {@link QueryId}. */
  get queryId(): string {
    return this.QueryId;
  }
  @Output() public LoadComplete = new EventEmitter<void>();

  /**
   * @deprecated Use {@link LoadComplete}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (loadComplete) keeps working. Must stay AFTER LoadComplete: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public loadComplete = this.LoadComplete;
  @Output() public LoadStarted = new EventEmitter<void>();

  /**
   * @deprecated Use {@link LoadStarted}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (loadStarted) keeps working. Must stay AFTER LoadStarted: class fields
   * initialise in order, and the other way round this captures undefined.
   */
  @Output() public loadStarted = this.LoadStarted;

  private readonly navigationService = inject(NavigationService, { optional: true });
  public CleanQueryId: string = '';

  ngOnInit(): void {
    // Clean any quotes that might have been added upstream
    this.CleanQueryId = (this.QueryId && typeof this.QueryId === 'string')
      ? this.QueryId.replace(/^['"]|['"]$/g, '')
      : this.QueryId;
  }

  OnQueryStart(): void {
    this.LoadStarted.emit();
  }

  OnQueryComplete(_result: RunQueryResult): void {
    this.LoadComplete.emit();
  }

  public OnDrilldownNavigateRequested(event: DrilldownNavigateRequest): void {
    this.navigationService?.OpenDrilldownTarget(event);
  }
}




























