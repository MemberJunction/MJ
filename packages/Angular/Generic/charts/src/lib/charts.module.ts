import { NgModule } from '@angular/core';
import { MJAreaChartComponent } from './area-chart/area-chart.component';
import { MJBarChartComponent } from './bar-chart/bar-chart.component';
import { MJComboChartComponent } from './combo-chart/combo-chart.component';
import { MJDonutChartComponent } from './donut-chart/donut-chart.component';
import { MJScatterChartComponent } from './scatter-chart/scatter-chart.component';

const CHART_COMPONENTS = [
    MJBarChartComponent,
    MJAreaChartComponent,
    MJDonutChartComponent,
    MJComboChartComponent,
    MJScatterChartComponent,
];

/** Convenience Angular module re-exporting all standalone `@memberjunction/ng-charts` widgets. */
@NgModule({
    imports: [...CHART_COMPONENTS],
    exports: [...CHART_COMPONENTS],
})
export class MJChartsModule {}
