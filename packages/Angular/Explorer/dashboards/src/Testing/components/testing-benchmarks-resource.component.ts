import { Component, OnInit, OnDestroy, ChangeDetectionStrategy } from '@angular/core';
import { ResourceData } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

/**
 * Testing Benchmarks Resource — hosts the generic metadata-driven Benchmarks workspace
 * (Leaderboard, Target Heatmap, Version Regression Trends, and Suite-Scoped Matrix & Pareto).
 */
@RegisterClass(BaseResourceComponent, 'TestingBenchmarksResource')
@Component({
  standalone: false,
  selector: 'mj-testing-benchmarks-resource',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-testing-benchmarks [Provider]="ProviderToUse"></app-testing-benchmarks>`,
  styles: [`:host { display: block; width: 100%; height: 100%; }`],
})
export class TestingBenchmarksResourceComponent extends BaseResourceComponent implements OnInit, OnDestroy {
  public ngOnInit(): void {
    super.ngOnInit();
    this.NotifyLoadComplete();
  }

  public ngOnDestroy(): void {
    super.ngOnDestroy();
  }

  public async GetResourceDisplayName(_data: ResourceData): Promise<string> {
    return 'Benchmarks';
  }

  public async GetResourceIconClass(_data: ResourceData): Promise<string> {
    return 'fa-solid fa-ranking-star';
  }
}
