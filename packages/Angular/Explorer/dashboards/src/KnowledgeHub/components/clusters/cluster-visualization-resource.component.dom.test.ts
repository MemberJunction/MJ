import '@angular/compiler';
import { CommonModule } from '@angular/common';
import { getTestBed, TestBed, type ComponentFixture } from '@angular/core/testing';
import { BrowserTestingModule, platformBrowserTesting } from '@angular/platform-browser/testing';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { ActivityService, NavigationService } from '@memberjunction/ng-shared';
import {
  ClusteringModule,
  ClusteringService,
  CLUSTER_COLORS,
  DefaultClusterConfig,
  type ClusterVisualizationResult,
} from '@memberjunction/ng-clustering';
import {
  MJButtonDirective,
  MJPageBodyComponent,
  MJPageHeaderComponent,
  MJPageLayoutComponent,
} from '@memberjunction/ng-ui-components';
import { ClusterVisualizationResourceComponent } from './cluster-visualization-resource.component';

try {
  getTestBed().initTestEnvironment(BrowserTestingModule, platformBrowserTesting());
} catch {
  // already initialized
}

function makeInitialResult(): ClusterVisualizationResult {
  return {
    Points: [
      { X: 100, Y: 100, ClusterId: 0, Label: 'Alpha', VectorKey: 'a', Metadata: { Name: 'Alpha' } },
      { X: 140, Y: 120, ClusterId: 0, Label: 'Beta', VectorKey: 'b', Metadata: { Name: 'Beta' } },
      { X: 120, Y: 160, ClusterId: 0, Label: 'Gamma', VectorKey: 'c', Metadata: { Name: 'Gamma' } },
      { X: 500, Y: 400, ClusterId: 1, Label: 'Delta', VectorKey: 'd', Metadata: { Name: 'Delta' } },
      { X: 540, Y: 420, ClusterId: 1, Label: 'Epsilon', VectorKey: 'e', Metadata: { Name: 'Epsilon' } },
      { X: 520, Y: 460, ClusterId: 1, Label: 'Zeta', VectorKey: 'f', Metadata: { Name: 'Zeta' } },
    ],
    Clusters: [
      { Id: 0, Label: 'Cluster 1', Color: CLUSTER_COLORS[0], MemberCount: 3 },
      { Id: 1, Label: 'Cluster 2', Color: CLUSTER_COLORS[1], MemberCount: 3 },
    ],
    Metrics: {
      SilhouetteScore: 0.72,
      ClusterCount: 2,
      ComputationTimeMs: 120,
      RecordCount: 6,
      OutlierCount: 0,
    },
    Config: DefaultClusterConfig(),
  };
}

function renderResource(): ComponentFixture<ClusterVisualizationResourceComponent> {
  vi.spyOn(ClusterVisualizationResourceComponent.prototype, 'ngAfterViewInit').mockResolvedValue();
  vi.spyOn(ClusterVisualizationResourceComponent.prototype, 'ngOnInit').mockReturnValue();

  TestBed.configureTestingModule({
    imports: [
      CommonModule,
      ClusteringModule,
      MJPageLayoutComponent,
      MJPageHeaderComponent,
      MJPageBodyComponent,
      MJButtonDirective,
    ],
    declarations: [ClusterVisualizationResourceComponent],
    providers: [
      { provide: NavigationService, useValue: {} },
      { provide: ActivityService, useValue: { Start: vi.fn(), Complete: vi.fn() } },
      { provide: ClusteringService, useValue: {} },
    ],
  });

  const fixture = TestBed.createComponent(ClusterVisualizationResourceComponent);
  fixture.componentInstance.Embedded = true;
  return fixture;
}

afterEach(() => {
  vi.restoreAllMocks();
  TestBed.resetTestingModule();
});

describe('ClusterVisualizationResourceComponent (DOM)', () => {
  it('updates cluster labels immutably so the OnPush cluster-scatter canvas re-renders legend and hull badges (F-7)', () => {
    const fixture = renderResource();
    const comp = fixture.componentInstance;

    const initialResult = makeInitialResult();
    const initialClusters = initialResult.Clusters;
    const initialCluster0 = initialClusters[0];
    const initialCluster1 = initialClusters[1];

    comp.Result = initialResult;
    fixture.detectChanges();

    const host = fixture.nativeElement as HTMLElement;
    const initialLegend = Array.from(host.querySelectorAll('.legend-label')).map((el) => el.textContent?.trim());
    const initialBadges = Array.from(host.querySelectorAll('[data-testid="cluster-semantic-badge"] text')).map((el) =>
      el.textContent?.trim(),
    );
    expect(initialLegend).toEqual(['Cluster 1', 'Cluster 2']);
    expect(initialBadges.some((t) => t?.includes('Cluster 1'))).toBe(true);

    // Simulate async LLM label update arriving after first render (same sequence as requestClusterLabelsFromLLM)
    comp.ClusterLabels = [
      { ClusterId: 0, Label: 'Billing Issues', IsUserEdited: false },
      { ClusterId: 1, Label: 'Cluster 2', IsUserEdited: false },
    ];
    comp['applyLabelsToResult']();
    comp['cdr'].detectChanges();

    expect(comp.Result).not.toBe(initialResult);
    expect(comp.Result?.Clusters).not.toBe(initialClusters);
    expect(comp.Result?.Clusters[0]).not.toBe(initialCluster0);
    expect(comp.Result?.Clusters[1]).toBe(initialCluster1);

    const updatedLegend = Array.from(host.querySelectorAll('.legend-label')).map((el) => el.textContent?.trim());
    const updatedBadges = Array.from(host.querySelectorAll('[data-testid="cluster-semantic-badge"] text')).map((el) =>
      el.textContent?.trim(),
    );
    expect(updatedLegend).toEqual(['Billing Issues', 'Cluster 2']);
    expect(updatedBadges.some((t) => t?.includes('Billing Issues'))).toBe(true);
  });
});
