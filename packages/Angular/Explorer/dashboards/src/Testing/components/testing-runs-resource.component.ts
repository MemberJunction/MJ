import { Component, OnInit, OnDestroy, ChangeDetectorRef, ChangeDetectionStrategy } from '@angular/core';
import { Subject } from 'rxjs';
import { takeUntil } from 'rxjs/operators';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent, UserSettingObject } from '@memberjunction/ng-shared';
import { TestingDialogService } from '@memberjunction/ng-testing';

/**
 * Testing Runs Resource — thin shim that renders the inner component.
 * The inner owns its own <mj-page-layout> + <mj-page-header> when used standalone.
 */
@RegisterClass(BaseResourceComponent, 'TestingRunsResource')
@Component({
  standalone: false,
  selector: 'mj-testing-runs-resource',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-testing-runs [InitialState]="InitialChildState" (StateChange)="OnChildStateChange($event)"></app-testing-runs>

    <!-- Slide Panel for Test Execution -->
    @if (testingDialogService.IsPanelOpen) {
      <mj-slide-panel
        Mode="slide"
        [Title]="testingDialogService.PanelOptions?.testId ? 'Test Execution' : 'Run Test'"
        [Resizable]="true"
        (Closed)="OnPanelClosed()">
        <app-test-run-dialog
          [PanelMode]="true"
          [selectedTestId]="testingDialogService.PanelOptions?.testId ?? null"
          [selectedSuiteId]="testingDialogService.PanelOptions?.suiteId ?? null"
          [runMode]="testingDialogService.PanelOptions?.mode ?? 'test'"
          (PanelClose)="OnPanelClosed()">
        </app-test-run-dialog>
      </mj-slide-panel>
    }
  `,
  styles: [`:host { display: block; width: 100%; height: 100%; }`]
})
export class TestingRunsResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
  public InitialChildState: UserSettingObject | null = null;
  protected override destroy$ = new Subject<void>();

  constructor(
    public TestingDialogService: TestingDialogService,
    private cdr: ChangeDetectorRef
  ) {
    super();
  }

  /** @deprecated Use {@link TestingDialogService}. */
  public get testingDialogService(): TestingDialogService {
    return this.TestingDialogService;
  }
  /** @deprecated Use {@link TestingDialogService}. */
  public set testingDialogService(value: TestingDialogService) {
    this.TestingDialogService = value;
  }

  ngOnInit(): void {
    super.ngOnInit();
    this.applyQueryParams(this.GetQueryParams());
    this.TestingDialogService.PanelStateChanged$.pipe(
      takeUntil(this.destroy$)
    ).subscribe(() => {
      this.cdr.detectChanges();
    });

    this.NotifyLoadComplete();
  }

  protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
    this.applyQueryParams(params);
    this.cdr.markForCheck();
  }

  public OnChildStateChange(state: UserSettingObject): void {
    const status = typeof state['status'] === 'string' && state['status'] !== 'all' ? state['status'] : null;
    const range = typeof state['timeRange'] === 'string' && state['timeRange'] !== '7d' ? state['timeRange'] : null;
    const q = typeof state['searchText'] === 'string' ? state['searchText'].trim() : '';
    this.UpdateQueryParams({
      status,
      range,
      q: q || null,
    });
  }

  private applyQueryParams(params: Record<string, string>): void {
    const next: UserSettingObject = {};
    if ('status' in params) next['status'] = params['status'] || 'all';
    if ('range' in params) next['timeRange'] = params['range'] || '7d';
    if ('q' in params) next['searchText'] = params['q'] ?? '';
    if (Object.keys(next).length > 0) {
      this.InitialChildState = next;
    }
  }

  ngOnDestroy(): void {
    super.ngOnDestroy();
    this.destroy$.next();
    this.destroy$.complete();
  }

  public OnPanelClosed(): void {
    this.TestingDialogService.ClosePanel();
    this.cdr.markForCheck();
  }

  async GetResourceDisplayName(data: ResourceData): Promise<string> {
    return 'Runs';
  }

  async GetResourceIconClass(data: ResourceData): Promise<string> {
    return 'fa-solid fa-play-circle';
  }
}
