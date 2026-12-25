import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { MapComponent } from '@memberjunction/ng-map';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { MapViewComponent } from './map-view.component';

@NgModule({
  declarations: [MapViewComponent],
  imports: [CommonModule, SharedGenericModule, MapComponent],
  exports: [MapViewComponent],
})
export class MapViewModule {}
