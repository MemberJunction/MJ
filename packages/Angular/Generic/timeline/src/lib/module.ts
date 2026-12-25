/**
 * @fileoverview Angular module for pure L1A `@memberjunction/ng-timeline`.
 */

import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { TimelineComponent } from './component/timeline.component';

@NgModule({
  declarations: [TimelineComponent],
  imports: [CommonModule],
  exports: [TimelineComponent],
})
export class TimelineModule {}
