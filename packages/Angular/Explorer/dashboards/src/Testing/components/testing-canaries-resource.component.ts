import { ChangeDetectionStrategy, ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import { Metadata, type IMetadataProvider, type IRemoteOperationProvider } from '@memberjunction/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import type {
  CanaryControlRequestEvent,
  CanaryDenominatorPolicy,
  CanaryPromoteRunEvent,
  CanaryReportDTO,
} from '@memberjunction/ng-testing';
import type { InspectableRunEntity } from '@memberjunction/testing-engine-base';
import {
  FetchCanaryReport,
  LoadTestingWorkbenchSnapshot,
  type AICanaryOption,
} from '../testing-workbench-data';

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
              [Report]="ActiveReport"
              [DenominatorPolicy]="DenominatorPolicy"
              [Loading]="IsLoading"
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
            [Provider]="EffectiveProvider"
            [SourceEntity]="PromoteEntity"
            [SourceRunId]="PromoteRunId"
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

  public ngOnInit(): void {
    super.ngOnInit();
    void this.LoadCanaries();
    this.NotifyLoadComplete();
  }

  public ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  public async LoadCanaries(): Promise<void> {
    this.IsLoading = true;
    this.ErrorMessage = null;
    this.cdr.markForCheck();
    try {
      const snap = await LoadTestingWorkbenchSnapshot(this.EffectiveProvider);
      this.CanaryOptions = snap.CanaryOptions;
      if (this.CanaryOptions.length > 0) {
        const running = this.CanaryOptions.find((c) => c.Status === 'Running');
        const nextId =
          this.CanaryOptions.some((c) => c.SplitTestID === this.SelectedCanaryId)
            ? this.SelectedCanaryId
            : (running?.SplitTestID ?? this.CanaryOptions[0].SplitTestID);
        this.SelectedCanaryId = nextId;
        await this.loadReport(nextId);
      } else {
        this.ActiveReport = null;
      }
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
    if (this.SelectedCanaryId) {
      void this.loadReport(this.SelectedCanaryId);
    }
  }

  public async OnControlRequested(event: CanaryControlRequestEvent): Promise<void> {
    const remote = this.EffectiveProvider as Partial<IRemoteOperationProvider>;
    if (typeof remote.RouteOperation !== 'function' || !this.SelectedCanaryId) return;
    const opKeyMap: Record<CanaryControlRequestEvent['Action'], string> = {
      Activate: 'Testing.ActivateCanary',
      Pause: 'Testing.PauseCanary',
      Kill: 'Testing.KillCanary',
      Resume: 'Testing.ResumeCanary',
      Complete: 'Testing.CompleteCanary',
      Promote: 'Testing.CompleteCanary',
    };
    const res = await remote.RouteOperation<Record<string, unknown>, unknown>(
      opKeyMap[event.Action],
      { SplitTestID: event.SplitTestID || this.SelectedCanaryId },
      { provider: this.EffectiveProvider },
    );
    if (!res.Success) {
      this.ErrorMessage = res.ErrorMessage ?? `Failed to ${event.Action} canary.`;
    } else {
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
