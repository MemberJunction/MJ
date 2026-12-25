import { Component, EventEmitter, Input, Output } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { CommonModule } from '@angular/common';
import { BehaviorSubject, of } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SharedService } from '@memberjunction/ng-shared';
import { TestEngineBase } from '@memberjunction/testing-engine-base';
import {
  CanaryHealthWidgetComponent,
  EvalFlywheelWidgetComponent,
  ParetoFrontierWidgetComponent,
  JudgeCalibrationWidgetComponent,
  EvalArchitectQueueWidgetComponent,
  TestingDialogService,
  TestingExecutionService,
  type CanaryControlRequestEvent,
  type CanaryReportDTO,
} from '@memberjunction/ng-testing';
import { TestingDashboardTabComponent } from './testing-dashboard-tab.component';
import { TestingDashboardComponent } from '../testing-dashboard.component';
import { TestingInstrumentationService } from '../services/testing-instrumentation.service';

@Component({ standalone: true, selector: 'mj-page-layout', template: '<ng-content></ng-content>' })
class StubPageLayout {}
@Component({ standalone: true, selector: 'mj-page-header', template: '<ng-content></ng-content><ng-content select="[actions]"></ng-content>' })
class StubPageHeader { @Input() Title = ''; @Input() Icon = ''; @Input() Subtitle = ''; }
@Component({ standalone: true, selector: 'mj-page-body', template: '<ng-content></ng-content>' })
class StubPageBody {}
@Component({ standalone: true, selector: 'mj-refresh-button', template: '' })
class StubRefreshButton { @Input() Loading = false; @Output() Clicked = new EventEmitter<void>(); }
@Component({ standalone: true, selector: 'mj-loading', template: '' })
class StubLoading { @Input() text = ''; }
@Component({ standalone: true, selector: 'mj-surface', template: '<ng-content></ng-content>' })
class StubSurface { @Input() Level = ''; @Input() Frameless = false; @Input() Padding = ''; }
@Component({ standalone: true, selector: 'mj-stat-tile', template: '' })
class StubStatTile {
  @Input() Label = ''; @Input() Value: unknown; @Input() IconName = '';
  @Input() IconTone = ''; @Input() Tone = ''; @Input() Size = '';
  @Input() Level = ''; @Input() Elevation = '';
  @Input() BadgeText: string | null = null; @Input() BadgeTone = ''; @Input() BadgeVariant = '';
}
@Component({ standalone: true, selector: 'mj-card', template: '<ng-content></ng-content>' })
class StubCard { @Input() Level = ''; @Input() Elevation = ''; @Input() Padding = ''; @Input() Gap = ''; }
@Component({ standalone: true, selector: 'mj-badge', template: '<ng-content></ng-content>' })
class StubBadge { @Input() Tone = ''; @Input() Variant = ''; @Input() Size = ''; @Input() Pill = false; }
@Component({ standalone: true, selector: 'mj-empty-state', template: '' })
class StubEmptyState { @Input() Size = ''; @Input() Icon = ''; @Input() Title = ''; @Input() Variant = ''; }
@Component({ standalone: true, selector: 'app-test-status-badge', template: '' })
class StubTestStatusBadge { @Input() status = ''; }
@Component({ standalone: true, selector: 'app-score-indicator', template: '' })
class StubScoreIndicator { @Input() score = 0; @Input() showBar = false; }
@Component({ standalone: true, selector: 'app-cost-display', template: '' })
class StubCostDisplay { @Input() cost = 0; }

function makeRunningReport(): CanaryReportDTO {
  return {
    SplitTestID: 'st-overview-1',
    Name: 'Overview Canary',
    Slug: 'overview-canary',
    Status: 'Running',
    TargetType: 'Agent',
    TargetID: 'agent-1',
    EligibilitySuiteRunID: 'sr-1',
    StickinessScope: 'Conversation',
    SampleRatePct: 100,
    KillReason: null,
    StartedAt: '2026-12-20T00:00:00Z',
    EndedAt: null,
    ConfidenceThreshold: 0.95,
    MinSampleSizePerVariant: 50,
    DenominatorPolicy: 'Evaluated Only',
    ExcludedSharedConversationCount: 0,
    SRM: {
      ChiSquare: 0.1,
      DegreesOfFreedom: 1,
      PValue: 0.75,
      AlertTriggered: false,
      Alpha: 0.01,
      TotalObserved: 100,
      ObservedCounts: [50, 50],
      ExpectedCounts: [50, 50],
    },
    WorkQueueLag: {
      PendingCount: 0,
      RunningCount: 0,
      ScoredCount: 100,
      FailedCount: 0,
      UnavailableCount: 0,
      ExcludedCount: 0,
    },
    Variants: [],
    Goals: [],
    LosingRuns: [],
    LatestSnapshotAt: '2026-12-21T00:00:00Z',
  };
}


function createStub<T extends object>(proto: T, props: Record<string, unknown>): T {
  const instance = Object.create(proto) as T;
  Object.assign(instance, props);
  return instance;
}

describe('TestingDashboardTabComponent Overview DOM (PR-1, PR-2)', () => {
  const notifySpy = vi.fn();

  beforeEach(() => {
    notifySpy.mockReset();
    Object.defineProperty(SharedService, 'Instance', {
      configurable: true,
      get: () => ({ CreateSimpleNotification: notifySpy }),
    });
    vi.spyOn(TestEngineBase.Instance, 'Config').mockResolvedValue(undefined);
  });

  function setupTestBed() {
    const isLoading$ = new BehaviorSubject<boolean>(false);
    const kpis$ = new BehaviorSubject({
      TotalTestsActive: 0,
      TotalTestRuns: 0,
      PassRateThisMonth: 0,
      PassRateTrend: 0,
      FailedTests: 0,
      SkippedTests: 0,
      TotalCostThisMonth: 0,
      AverageDuration: 0,
      TestsPendingReview: 0,
    });
    TestBed.configureTestingModule({
      imports: [
        CommonModule,
        CanaryHealthWidgetComponent,
        EvalFlywheelWidgetComponent,
        ParetoFrontierWidgetComponent,
        JudgeCalibrationWidgetComponent,
        EvalArchitectQueueWidgetComponent,
        StubPageLayout,
        StubPageHeader,
        StubPageBody,
        StubRefreshButton,
        StubLoading,
        StubSurface,
        StubStatTile,
        StubCard,
        StubBadge,
        StubEmptyState,
        StubTestStatusBadge,
        StubScoreIndicator,
        StubCostDisplay,
      ],
      declarations: [TestingDashboardTabComponent],
      providers: [
        {
          provide: TestingInstrumentationService,
          useValue: {
            isLoading$,
            kpis$,
            testRuns$: of([]),
            suiteHierarchy$: of([]),
            refresh: vi.fn(),
          },
        },
        {
          provide: TestingExecutionService,
          useValue: { ActiveRuns$: of([]) },
        },
        {
          provide: TestingDialogService,
          useValue: { OpenTestMonitor: vi.fn() },
        },
      ],
    });
    return { isLoading$, kpis$ };
  }

  it('hides flywheel and intelligence cards when rendered standalone without host inputs (PR-1)', () => {
    setupTestBed();
    const fixture = TestBed.createComponent(TestingDashboardTabComponent);
    fixture.componentInstance.IsLoading = false;
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('mj-eval-flywheel-widget')).toBeNull();
    expect(fixture.nativeElement.querySelector('.intelligence-grid')).toBeNull();
  });

  it('maps KPI cards to semantic icons and non-warning/non-check tones for cost and pending review', async () => {
    const { kpis$ } = setupTestBed();
    const fixture = TestBed.createComponent(TestingDashboardTabComponent);
    const comp = fixture.componentInstance;
    comp.IsLoading = false;
    await comp.ngOnInit();
    kpis$.next({
      TotalTestsActive: 8,
      TotalTestRuns: 10,
      PassRateThisMonth: 100,
      PassRateTrend: 0,
      FailedTests: 0,
      SkippedTests: 0,
      TotalCostThisMonth: 0,
      AverageDuration: 1200,
      TestsPendingReview: 5,
    });
    fixture.detectChanges();

    const costCard = comp.KpiCards.find((k) => k.title === 'Total Cost')!;
    const pendingCard = comp.KpiCards.find((k) => k.title === 'Pending Review')!;
    expect(costCard.color).toBe('info');
    expect(comp.GetKpiIconName(costCard)).toBe('dollar');
    expect(pendingCard.color).toBe('info');
    expect(comp.GetKpiIconName(pendingCard)).toBe('clipboard');
  });

  it('clicks Pause on Overview canary card and routes Testing.ControlCanary after confirmation (PR-2)', async () => {
    setupTestBed();
    const fixture = TestBed.createComponent(TestingDashboardTabComponent);
    const comp = fixture.componentInstance;
    comp.ShowWorkbenchIntelligence = true;
    comp.IsLoading = false;
    comp.ActiveCanaryReport = makeRunningReport();
    fixture.detectChanges();

    const emitted: CanaryControlRequestEvent[] = [];
    comp.CanaryControlRequested.subscribe((ev) => emitted.push(ev));

    const pauseBtn = fixture.nativeElement.querySelector('[data-testid="canary-pause-btn"]') as HTMLButtonElement | null;
    expect(pauseBtn).not.toBeNull();
    pauseBtn!.click();
    expect(emitted).toEqual([{ SplitTestID: 'st-overview-1', Action: 'Pause' }]);

    // Pipe emitted event into the workbench host handler and verify Testing.ControlCanary is routed after confirmation
    const routeSpy = vi.fn().mockResolvedValue({ Success: true, Output: {} });
    const confirmSpy = vi.fn().mockResolvedValue(true);
    const host = createStub<TestingDashboardComponent>(TestingDashboardComponent.prototype, {
      cdr: { markForCheck: vi.fn(), detectChanges: vi.fn() },
      confirmService: { Confirm: confirmSpy },
      loadCanaryReport: vi.fn().mockResolvedValue(undefined),
      CanaryErrorMessage: null,
    });
    Object.defineProperty(host, 'ProviderToUse', {
      configurable: true,
      get: () => ({ RouteOperation: routeSpy }),
    });

    await host.OnCanaryControlRequested(emitted[0]);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(routeSpy).toHaveBeenCalledWith(
      'Testing.ControlCanary',
      { SplitTestID: 'st-overview-1', Action: 'Pause' },
      expect.any(Object),
    );
  });
});
