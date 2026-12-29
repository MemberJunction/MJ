import { NgModule } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { FFlowModule } from '@foblex/flow';
import { CodeEditorModule } from '@memberjunction/ng-code-editor';
import { MJAlertComponent, MJEmptyStateComponent, MJAccordionModule } from '@memberjunction/ng-ui-components';

// Generic components
import { DiagramCanvasComponent } from './components/diagram-canvas.component';
import { FlowEditorComponent } from './components/flow-editor.component';
import { FlowNodeComponent } from './components/flow-node.component';
import { FlowPaletteComponent } from './components/flow-palette.component';
import { FlowToolbarComponent } from './components/flow-toolbar.component';
import { FlowStatusBarComponent } from './components/flow-status-bar.component';

// Agent-specific components
import { FlowAgentEditorComponent } from './agent-editor/flow-agent-editor.component';
import { AgentPropertiesPanelComponent } from './agent-editor/agent-properties-panel.component';
import { AgentStepListComponent } from './agent-editor/agent-step-list.component';
import { SharedGenericModule } from '@memberjunction/ng-shared-generic';

@NgModule({
  declarations: [
    // Generic
    FlowEditorComponent,
    FlowNodeComponent,
    FlowPaletteComponent,
    FlowToolbarComponent,
    FlowStatusBarComponent,
    // Agent-specific
    FlowAgentEditorComponent,
    AgentPropertiesPanelComponent,
    AgentStepListComponent
  ],
  imports: [
    SharedGenericModule,
    CommonModule,
    FormsModule,
    FFlowModule,
    CodeEditorModule,
    DiagramCanvasComponent,
    MJEmptyStateComponent,
    MJAlertComponent,
    MJAccordionModule
  ],
  exports: [
    // Generic — for any consumer
    DiagramCanvasComponent,
    FlowEditorComponent,
    FlowNodeComponent,
    FlowPaletteComponent,
    FlowToolbarComponent,
    FlowStatusBarComponent,
    // Agent-specific
    FlowAgentEditorComponent,
    AgentPropertiesPanelComponent,
    AgentStepListComponent
  ]
})
export class FlowEditorModule { }
