import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Metadata, type IMetadataProvider } from '@memberjunction/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { BaseResourceComponent, SharedService } from '@memberjunction/ng-shared';
import type {
  CanaryControlRequestEvent,
  CanaryDenominatorPolicy,
  CanaryPromoteRunEvent,
  CanaryReportDTO,
  PromotionSuiteOption,
} from '@memberjunction/ng-testing';
import { TestEngineBase, type InspectableRunEntity } from '@memberjunction/testing-engine-base';
import {
  ExecuteCanaryControl,
  FetchCanaryReport,
  LoadCanaryOptions,
  type AICanaryOption,
} from '../testing-workbench-data';
import {
  LoadTestingWorkbenchFilters,
  SaveTestingWorkbenchFilters,
} from '../testing-workbench-prefs';

/**
 * Testing Live Canaries Resource — dedicated App Nav surface for production AI Canary
 * rollouts, SRM health diagnostics, kill switches, and promoting failing runs to tests.
 */
@RegisterClass(BaseResourceComponent, 'TestingCanariesResource')
@Component({
  standalone: false,
  selector: 'mj-testing-canaries-resource',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <mj-page-layout class="canaries-page">
      <mj-page-header
        Title="Live Canaries"
        Icon="fa-solid fa-heart-pulse"
        Subtitle="Gradual production rollouts, sample ratio mismatch (SRM) health, and automated kill switches">
        <div actions>
          @if (CanaryOptions.length > 0) {
            <select
              class="canary-select"
              aria-label="Select canary experiment"
              data-testid="canary-experiment-select"
              [ngModel]="SelectedCanaryId"
              (ngModelChange)="OnSelectCanary($event)">
              @for (opt of CanaryOptions; track opt.SplitTestID) {
                <option [value]="opt.SplitTestID">{{ opt.Name }} ({{ opt.Status }})</option>
              }
            </select>
          }
          <mj-refresh-button [Loading]="IsLoading" (Clicked)="LoadCanaries()"></mj-refresh-button>
        </div>
      </mj-page-header>
      <mj-page-body>
        <div class="canaries-body" data-testid="canaries-workspace">
          @if (ErrorMessage) {
            <mj-alert Variant="error" Size="sm" [Message]="ErrorMessage"></mj-alert>
          }
          @if (IsLoading) {
            <div class="canaries-loading"><mj-loading text="Loading live canary experiments..."></mj-loading></div>
          } @else if (CanaryOptions.length === 0) {
            <mj-empty-state
              Icon="fa-solid fa-heart-pulse"
              Title="No AI canary experiments configured"
              Message="Graduate a passing Test Suite into a live production canary from any MJ: Test Suite form." />
          } @else {
            <mj-ai-canary-panel
              [Provider]="EffectiveProvider"
              [Report]="ActiveReport"
              [DenominatorPolicy]="DenominatorPolicy"
              [Loading]="IsLoading"
              [ErrorMessage]="ErrorMessage"
              (DenominatorPolicyChange)="OnDenominatorPolicyChange($event)"
              (ControlRequested)="OnControlRequested($event)"
              (PromoteRunToTest)="OnPromoteRun($event)">
            </mj-ai-canary-panel>
          }
        </div>
      </mj-page-body>

      @if (PromoteEntity && PromoteRunId) {
        <mj-slide-panel
          Mode="slide"
          Title="Promote Canary Run to Test"
          [Resizable]="true"
          (Closed)="OnClosePromote()">
          <mj-test-promotion-dialog
            [Open]="true"
            [Provider]="EffectiveProvider"
            [SourceEntity]="PromoteEntity"
            [SourceRunId]="PromoteRunId"
            [Suites]="PromotionSuiteOptions"
            (Cancelled)="OnClosePromote()">
          </mj-test-promotion-dialog>
        </mj-slide-panel>
      }
    </mj-page-layout>
  `,
  styles: [`
    :host { display: block; width: 100%; height: 100%; }
    .canaries-body { padding: 16px; display: flex; flex-direction: column; gap: 16px; }
    .canaries-loading { padding: 40px; text-align: center; }
    .canary-select {
      padding: 6px 10px;
      border-radius: 6px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 13px;
      min-width: 240px;
    }
  `],
})
export class TestingCanariesResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
  private readonly cdr = inject(ChangeDetectorRef);

  public IsLoading = false;
  public ErrorMessage: string | null = null;
  public CanaryOptions: AICanaryOption[] = [];
  public SelectedCanaryId = '';
  public ActiveReport: CanaryReportDTO | null = null;
  public DenominatorPolicy: CanaryDenominatorPolicy = 'Evaluated Only';
  public PromoteEntity: InspectableRunEntity | null = null;
  public PromoteRunId: string | null = null;

  public get EffectiveProvider(): IMetadataProvider {
    return this.ProviderToUse ?? Metadata.Provider;
  }

  public PromotionSuiteOptions: PromotionSuiteOption[] = [];

  private async loadPromotionSuiteOptions(): Promise<void> {
    try {
      await TestEngineBase.Instance.Config(false);
      this.PromotionSuiteOptions = (TestEngineBase.Instance.TestSuites ?? []).map((s) => ({ ID: s.ID, Name: s.Name }));
      this.cdr.markForCheck();
    } catch {
      // Non-fatal: suite picker remains empty if metadata unavailable
    }
  }

  ngOnInit(): void {
    super.ngOnInit();
    const filters = LoadTestingWorkbenchFilters();
    this.DenominatorPolicy = filters.Canary.DenominatorMode;
    void this.loadPromotionSuiteOptions();
    void this.LoadCanaries();
    this.NotifyLoadComplete();
  }

  ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  public async LoadCanaries(): Promise<void> {
    this.IsLoading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();
    try {
      const { Options, ErrorMessage } = await LoadCanaryOptions(this.EffectiveProvider);
      if (ErrorMessage) {
        this.ErrorMessage = ErrorMessage;
      }
      this.CanaryOptions = Options;
      if (this.CanaryOptions.length > 0) {
        const running = this.CanaryOptions.find((c) => c.Status === 'Running');
        const nextId =
          this.CanaryOptions.some((c) => UUIDsEqual(c.SplitTestID, this.SelectedCanaryId))
            ? this.SelectedCanaryId
            : (running?.SplitTestID ?? this.CanaryOptions[0].SplitTestID);
        this.SelectedCanaryId = nextId;
        await this.loadReport(nextId);
      } else {
        this.ActiveReport = null;
      }
    } catch (error) {
      this.ErrorMessage = error instanceof Error ? error.message : 'Failed to load live canary experiments.';
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public OnSelectCanary(id: string): void {
    this.SelectedCanaryId = id;
    void this.loadReport(id);
  }

  public OnDenominatorPolicyChange(policy: CanaryDenominatorPolicy): void {
    this.DenominatorPolicy = policy;
    const filters = LoadTestingWorkbenchFilters();
    filters.Canary.DenominatorMode = policy;
    void SaveTestingWorkbenchFilters(filters);
    if (this.SelectedCanaryId) {
      void this.loadReport(this.SelectedCanaryId);
    }
  }

  public async OnControlRequested(event: CanaryControlRequestEvent): Promise<void> {
    const splitTestId = event.SplitTestID || this.SelectedCanaryId;
    if (!splitTestId) return;
    const result = await ExecuteCanaryControl(this.EffectiveProvider, {
      SplitTestID: splitTestId,
      Action: event.Action,
    });
    if (!result.Success) {
      this.ErrorMessage = result.ErrorMessage ?? `Failed to ${event.Action} canary.`;
      SharedService.Instance.CreateSimpleNotification(this.ErrorMessage, 'error', 4000);
    } else {
      SharedService.Instance.CreateSimpleNotification(`Canary ${event.Action} succeeded.`, 'success', 2500);
      await this.LoadCanaries();
    }
    this.cdr.markForCheck();
  }

  public OnPromoteRun(event: CanaryPromoteRunEvent): void {
    this.PromoteEntity = event.RunEntity ?? 'MJ: AI Agent Runs';
    this.PromoteRunId = event.RunID;
    this.cdr.markForCheck();
  }

  public OnClosePromote(): void {
    this.PromoteEntity = null;
    this.PromoteRunId = null;
    this.cdr.markForCheck();
  }

  private async loadReport(splitTestId: string): Promise<void> {
    const res = await FetchCanaryReport(this.EffectiveProvider, splitTestId, this.DenominatorPolicy);
    this.ActiveReport = res.Report;
    this.ErrorMessage = res.ErrorMessage;
    this.cdr.markForCheck();
  }

  public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Canaries';
  }

  public async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-heart-pulse';
  }
}
