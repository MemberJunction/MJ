import { NgModule } from '@angular/core';
import { EntityPermissionsGridComponent } from './grid/entity-permissions-grid.component';
import { CommonModule } from '@angular/common';

import { ContainerDirectivesModule } from '@memberjunction/ng-container-directives';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';
import { FormsModule } from '@angular/forms';
import { EntityPermissionsSelectorWithGridComponent } from './entity-selector-with-grid/entity-selector-with-grid.component';
import { FieldPermissionsGridComponent } from './field-grid/field-permissions-grid.component';
import { FieldAccessSimulatorComponent } from './field-simulator/field-access-simulator.component';
import { MJAlertComponent, MJButtonDirective, MJDropdownComponent } from '@memberjunction/ng-ui-components';

@NgModule({
  declarations: [
    EntityPermissionsGridComponent,
    EntityPermissionsSelectorWithGridComponent,
    FieldPermissionsGridComponent,
    FieldAccessSimulatorComponent
  ],
  imports: [
    CommonModule,
    FormsModule,
    ContainerDirectivesModule,
    SharedGenericModule,
    MJButtonDirective,
    MJDropdownComponent,
    MJAlertComponent
  ],
  exports: [
    EntityPermissionsGridComponent,
    EntityPermissionsSelectorWithGridComponent,
    FieldPermissionsGridComponent,
    FieldAccessSimulatorComponent
  ]
})
export class EntityPermissionsModule { }
