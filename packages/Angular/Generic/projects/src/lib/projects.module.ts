import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import {
  MJButtonDirective,
  MJDialogActionsComponent,
  MJDialogComponent,
} from '@memberjunction/ng-ui-components';
import { ResourcePermissionsModule } from '@memberjunction/ng-resource-permissions';
import { ProjectPillComponent } from './project-pill.component';
import { ProjectCardComponent } from './project-card.component';
import { ProjectItemCardHostComponent } from './project-item-card-host.component';
import { LinkToProjectDialogComponent } from './link-to-project-dialog.component';
import { ProjectHubViewComponent } from './project-hub-view.component';

@NgModule({
  declarations: [
    ProjectPillComponent,
    ProjectCardComponent,
    ProjectItemCardHostComponent,
    LinkToProjectDialogComponent,
    ProjectHubViewComponent,
  ],
  imports: [
    CommonModule,
    FormsModule,
    MJButtonDirective,
    MJDialogComponent,
    MJDialogActionsComponent,
    ResourcePermissionsModule,
  ],
  exports: [
    ProjectPillComponent,
    ProjectCardComponent,
    ProjectItemCardHostComponent,
    LinkToProjectDialogComponent,
    ProjectHubViewComponent,
  ],
})
export class ProjectsModule {}
