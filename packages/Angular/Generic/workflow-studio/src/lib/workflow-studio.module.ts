import { NgModule } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AngularSplitModule } from 'angular-split';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { FlowEditorModule } from '@memberjunction/ng-flow-editor';
import { WorkflowStudioComponent } from './workflow-studio.component';
import { WorkflowArtifactViewerComponent } from './workflow-artifact-viewer.component';

@NgModule({
    imports:[FormsModule, AngularSplitModule, MJButtonDirective, FlowEditorModule],
    declarations:[WorkflowStudioComponent, WorkflowArtifactViewerComponent],
    exports:[WorkflowStudioComponent, WorkflowArtifactViewerComponent]
})
export class WorkflowStudioModule {}
