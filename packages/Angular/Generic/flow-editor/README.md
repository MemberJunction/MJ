# @memberjunction/ng-flow-editor

A generic, entity-agnostic visual flow editor component powered by Foblex Flow, with an agent-specific Flow Agent Editor for building AI agent workflows.

## Installation

```bash
npm install @memberjunction/ng-flow-editor
```

## Overview

The Flow Editor provides a canvas-based visual editor for building node-and-connection graphs. It wraps [Foblex Flow](https://www.foblex.com/flow) with a clean MemberJunction-style API and includes automatic layout via the Dagre graph algorithm. A specialized Agent Editor component is also included for visually designing AI agent step flows.

```mermaid
flowchart TD
    subgraph Generic["Generic Flow Editor"]
        A["FlowEditorComponent"] --> B["FlowNodeComponent"]
        A --> C["FlowPaletteComponent"]
        A --> D["FlowToolbarComponent"]
        A --> E["FlowStatusBarComponent"]
    end
    subgraph Agent["Agent Editor"]
        F["FlowAgentEditorComponent"] --> G["AgentPropertiesPanelComponent"]
        F --> H["AgentStepListComponent"]
        F --> I["AgentFlowTransformerService"]
        I --> A
    end
    subgraph Services["Services"]
        J["FlowStateService"]
        K["FlowLayoutService (Dagre)"]
    end

    A --> J
    A --> K

    style Generic fill:#2d6a9f,stroke:#1a4971,color:#fff
    style Agent fill:#7c5295,stroke:#563a6b,color:#fff
    style Services fill:#2d8659,stroke:#1a5c3a,color:#fff
```

## Usage

### Module Import

```typescript
import { FlowEditorModule } from '@memberjunction/ng-flow-editor';

@NgModule({
  imports: [FlowEditorModule]
})
export class YourModule {}
```

### Basic Flow Editor

```html
<mj-flow-editor
  [Nodes]="myNodes"
  [Connections]="myConnections"
  [NodeTypes]="myNodeTypes"
  [ShowMinimap]="true"
  [ShowPalette]="true"
  [ShowGrid]="true"
  (NodeSelected)="onNodeSelected($event)"
  (ConnectionCreated)="onConnectionCreated($event)"
  (NodesChanged)="onNodesChanged($event)">
</mj-flow-editor>
```

### Agent Flow Editor

```html
<mj-flow-agent-editor
  [AgentId]="selectedAgentId"
  [ReadOnly]="false"
  (StepSelected)="onStepSelected($event)"
  (FlowChanged)="onFlowChanged($event)">
</mj-flow-agent-editor>
```

## Components

| Component | Selector | Purpose |
|-----------|----------|---------|
| `FlowEditorComponent` | `mj-flow-editor` | Generic canvas-based flow editor |
| `FlowNodeComponent` | internal | Renders individual nodes on the canvas |
| `FlowPaletteComponent` | internal | Draggable palette of node types |
| `FlowToolbarComponent` | internal | Toolbar with zoom, layout, grid controls |
| `FlowStatusBarComponent` | internal | Displays node/connection counts |
| `FlowAgentEditorComponent` | `mj-flow-agent-editor` | Agent-specific flow editor wrapper |
| `AgentPropertiesPanelComponent` | internal | Agent property editing panel |
| `AgentStepListComponent` | internal | List of agent steps |

## FlowEditorComponent API

### Inputs

| Property | Type | Default | Description |
|----------|------|---------|-------------|
| `Nodes` | `FlowNode[]` | `[]` | Array of flow nodes |
| `Connections` | `FlowConnection[]` | `[]` | Array of connections between nodes |
| `NodeTypes` | `FlowNodeTypeConfig[]` | `[]` | Available node type definitions |
| `ReadOnly` | `boolean` | `false` | Disable editing |
| `ShowMinimap` | `boolean` | `true` | Show minimap overlay |
| `ShowPalette` | `boolean` | `true` | Show the node palette |
| `ShowGrid` | `boolean` | `true` | Show background grid |
| `ShowStatusBar` | `boolean` | `true` | Show the status bar |
| `ShowToolbar` | `boolean` | `true` | Show the toolbar |
| `ShowLegend` | `boolean` | `true` | Show the node type legend |
| `GridSize` | `number` | `20` | Grid snap size in pixels |
| `AutoLayoutDirection` | `FlowLayoutDirection` | `'vertical'` | Dagre auto-layout direction |

### Outputs

| Event | Type | Description |
|-------|------|-------------|
| `NodeSelected` | `EventEmitter<FlowNode \| null>` | A node was selected or deselected |
| `NodeAdded` | `EventEmitter<FlowNodeAddedEvent>` | A node was added to the canvas |
| `NodeRemoved` | `EventEmitter<FlowNode>` | A node was removed |
| `NodeMoved` | `EventEmitter<FlowNodeMovedEvent>` | A node was repositioned |
| `ConnectionCreated` | `EventEmitter<FlowConnectionCreatedEvent>` | A connection was created |
| `ConnectionRemoved` | `EventEmitter<FlowConnection>` | A connection was removed |
| `ConnectionReassigned` | `EventEmitter<FlowConnectionReassignedEvent>` | A connection endpoint was moved |
| `SelectionChanged` | `EventEmitter<FlowSelectionChangedEvent>` | Selection state changed |
| `NodesChanged` | `EventEmitter<FlowNode[]>` | The nodes array was modified |
| `ConnectionsChanged` | `EventEmitter<FlowConnection[]>` | The connections array was modified |
| `NodeEditRequested` | `EventEmitter<FlowNode>` | Double-click to edit a node |

## Exported Types

- `FlowNode` -- A node on the canvas with id, type, label, position, size, ports, badges
- `FlowConnection` -- A connection between two node ports with optional label
- `FlowNodeTypeConfig` -- Configuration for a node type (icon, color, ports, palette info)
- `FlowNodePort` -- Input/output port definition
- `FlowPosition` / `FlowSize` -- Position and size types
- `FlowSnapshot` -- Serializable snapshot of the entire flow state
- `FlowLayoutDirection` -- `'vertical' | 'horizontal'`
- `FlowStepDomainPreset` / `FlowStepDomainPresetProvider` / `FlowStepDomainPresetRegistry` -- the domain step preset seam (see below)

## Domain Step Presets (`FlowStepDomainPreset`)

Any package can add ready-made steps to the Flow Agent editor's palette without the editor knowing
that package exists. A preset is a named, pre-configured instance of an existing runtime step type
— one of `FLOW_STEP_PRESET_BASE_TYPES` (`Action`, `Sub-Agent`, `Prompt`, `Human`, `External`, `Wait`,
`ForEach`, `While`; never `Decision`, never the compiler-rejected `Custom`, checked at runtime too) —
so the compiler and dispatcher can always run it. A `Wait` preset sets exactly one of `until` or
`durationSeconds`; applying it drops the base step's other field so the step stays valid. Those are
the only timing keys the compiler reads, and `ValidateFlowStepDomainPreset` (which `Register` and
`GetPresets` apply) refuses a `Wait` preset whose timing would not run:

| Key | Accepted | Refused |
|---|---|---|
| `durationSeconds` | a finite number of seconds greater than zero (`60`) | `0`, negatives, `NaN`, `Infinity`, non-numbers |
| `until` | an ISO-8601 timestamp naming a real calendar moment (`'2027-01-01T00:00:00Z'`) or `'payload.<path>'` with at least one non-empty segment | empty or whitespace strings, unparseable text, impossible dates (`'2027-02-30'`, hour `24`), bare `'payload'` / `'payload.'` / empty path segments, non-strings |
| `duration` | never — the compiler ignores it, so use `durationSeconds` | always |

```typescript
import { RegisterClass } from '@memberjunction/global';
import { FlowStepDomainPresetProvider, type FlowStepDomainPreset } from '@memberjunction/ng-flow-editor';

@RegisterClass(FlowStepDomainPresetProvider, 'Marketing')
export class MarketingFlowPresets extends FlowStepDomainPresetProvider {
  public GetPresets(): FlowStepDomainPreset[] {
    return [{
      Key: 'marketing.wait-for-reply',
      Domain: 'Marketing',
      Label: 'Wait for Reply',
      Icon: 'fa-reply',
      Color: 'var(--mj-brand-primary)',   // a semantic token; tints use color-mix, so it follows the theme
      BaseStepType: 'External',
      DefaultConfiguration: { domain: 'email-reply' },
    }];
  }
}
```

- `FlowStepDomainPresetRegistry.Instance` merges ClassFactory providers with imperative
  `Register(preset)` calls (an imperative registration overrides a provider preset with the same key).
- The palette shows presets under their `Domain` (`AgentFlowTransformerService.GetNodeTypeConfigs()`);
  a preset entry's node type is `preset:<Key>`.
- Dropping or clicking a preset creates a step of `BaseStepType` named `DefaultStepName ?? Label`,
  whose `Configuration` is the base type's defaults overlaid with `DefaultConfiguration`, plus
  `domainPreset: <Key>`. The canvas node and the properties panel show the preset's icon, accent and
  domain. A step whose preset is later unregistered renders as its base type and keeps working.
- `FlowAgentEditorComponent.ApplyDomainPreset(step, preset)` is a protected extension point for
  host-specific wiring.

## Services

| Service | Purpose |
|---------|---------|
| `FlowStateService` | Manages undo/redo, snapshots, dirty state |
| `FlowLayoutService` | Dagre-based auto-layout for flow graphs |
| `AgentFlowTransformerService` | Transforms MJ Agent entities into flow graph data |

## Dependencies

- [@memberjunction/core](../../../MJCore/readme.md) -- Core MJ functionality
- [@memberjunction/core-entities](../../../MJCoreEntities/readme.md) -- Entity types for agent editor
- `@foblex/flow` -- Canvas rendering engine
- `@dagrejs/dagre` -- Graph layout algorithm
