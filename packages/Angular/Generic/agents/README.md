# @memberjunction/ng-agents

Reusable Angular components for AI Agent management in MemberJunction applications, including permissions management and agent creation with panel, dialog, and slide-over presentation modes.

## Overview

This package provides a complete set of UI components for managing AI Agents within MemberJunction. Each feature area (permissions and agent creation) offers three presentation variants -- an embeddable panel, a centered modal dialog, and a right-side slide-over/slide-in -- so you can integrate agent management into any layout pattern.

```mermaid
graph TD
    A[AgentsModule] --> B[Permissions Components]
    A --> C[Create Agent Components]
    A --> D[Services]

    B --> B1["AgentPermissionsPanelComponent
    (embeddable)"]
    B --> B2["AgentPermissionsDialogComponent
    (modal)"]
    B --> B3["AgentPermissionsSlideoverComponent
    (slide-over)"]

    C --> C1["CreateAgentPanelComponent
    (embeddable)"]
    C --> C2["CreateAgentDialogComponent
    (modal)"]
    C --> C3["CreateAgentSlideInComponent
    (slide-in)"]

    D --> D1[AgentPermissionsService]
    D --> D2[CreateAgentService]

    style A fill:#2d6a9f,stroke:#1a4971,color:#fff
    style B fill:#7c5295,stroke:#563a6b,color:#fff
    style C fill:#2d8659,stroke:#1a5c3a,color:#fff
    style D fill:#b8762f,stroke:#8a5722,color:#fff
```

## Installation

```bash
npm install @memberjunction/ng-agents
```

## Usage

### Module Import

```typescript
import { AgentsModule } from '@memberjunction/ng-agents';

@NgModule({
  imports: [AgentsModule]
})
export class YourModule { }
```

### Permissions Components

#### Embeddable Panel

```html
<mj-agent-permissions-panel
  [agentId]="selectedAgentId"
  (permissionsChanged)="onPermissionsChanged($event)">
</mj-agent-permissions-panel>
```

#### Modal Dialog

```html
<mj-agent-permissions-dialog
  [visible]="showPermissionsDialog"
  [agentId]="selectedAgentId"
  (dialogClosed)="onPermissionsDialogClosed()">
</mj-agent-permissions-dialog>
```

#### Slide-Over

```html
<mj-agent-permissions-slideover
  [visible]="showPermissionsSlide"
  [agentId]="selectedAgentId"
  (closed)="onSlideoverClosed()">
</mj-agent-permissions-slideover>
```

### Skill Permissions Components

Skill permissions mirror the agent permissions components exactly, backed by `MJ: AI Skill Permissions`
(the skill sibling of `MJ: AI Agent Permissions`) via `SkillPermissionsService`. Same grantee (User/Role) +
View/Run/Edit/Delete model, same open-by-default semantics. The owner is the skill's `CreatedByUserID`.

```html
<!-- Embeddable panel -->
<mj-skill-permissions-panel
  [Skill]="selectedSkill"
  (PermissionsChanged)="onSkillPermsChanged()">
</mj-skill-permissions-panel>

<!-- Modal dialog -->
<mj-skill-permissions-dialog
  [Skill]="selectedSkill"
  (Closed)="onSkillPermsDialogClosed()">
</mj-skill-permissions-dialog>
```

See the **[Agent Skills & Plan Mode Guide](../../../../guides/AGENT_SKILLS_AND_PLAN_MODE_GUIDE.md)** and
**[Unified Permissions Guide](../../../../guides/UNIFIED_PERMISSIONS_GUIDE.md)** for the full permission model.

### Create Agent Components

#### Embeddable Panel

Set `PickerResultType="simple"` when you only need to select prompts and actions.
The dialog and slide-in use this mode automatically. They request `ID`, `Name` and
`Description` for up to 1,000 active prompts and actions per list in a single batch.
Complete lists are searched locally. For larger lists, typing pauses for 250 ms
before a scoped search across all active names and descriptions. The picker
shows pages of 20 choices, sorted by name and then ID.

```html
<mj-create-agent-panel
  PickerResultType="simple"
  (Created)="onAgentCreated($event)"
  (Cancelled)="onCreateCancelled()">
</mj-create-agent-panel>
```

Omit `PickerResultType` to keep full entities in the panel's `AvailablePrompts`,
`AvailableActions`, `FilteredPrompts`, `FilteredActions`, `LinkedPrompts` and `LinkedActions`.
Choose the mode before initialization. For a typed reference to the projected panel,
use `CreateAgentPanelComponent<'simple'>`.

In either mode, `Created` emits a `CreateAgentResult` with the unsaved agent and any
unsaved prompt and action **link entities**. The host saves those records.
Pass `[Provider]` to the panel, dialog or slide-in to use a specific MJ connection.

#### Modal Dialog

```html
@if (showCreateDialog) {
  <mj-create-agent-dialog
    (Created)="onAgentCreated($event)"
    (Closed)="showCreateDialog = false">
  </mj-create-agent-dialog>
}
```

#### Slide-In

```html
@if (showCreateSlideIn) {
  <mj-create-agent-slidein
    (Created)="onAgentCreated($event)"
    (Closed)="showCreateSlideIn = false">
  </mj-create-agent-slidein>
}
```

### Programmatic Dialog Access

Pass the provider as the final argument to `OpenDialog(config, provider)`,
`OpenSlideIn(config, provider)`, `OpenSubAgentDialog(id, name, provider)` or
`OpenSubAgentSlideIn(id, name, provider)`. Omitting it uses the default connection.

```typescript
import { CreateAgentService } from '@memberjunction/ng-agents';

constructor(private createAgentService: CreateAgentService) {}

public OpenCreateAgent() {
  this.createAgentService.OpenDialog({}, this.ProviderToUse).subscribe(({ Cancelled, Result }) => {
    if (!Cancelled && Result) {
      this.onAgentCreated(Result);
    }
  });
}
```

## Dependencies

| Package | Description |
|---------|-------------|
| `@memberjunction/core` | Core framework |
| `@memberjunction/core-entities` | Entity type definitions |
| `@memberjunction/global` | Global utilities |
| `@memberjunction/ai-core-plus` | AI core plus functionality |
| `@memberjunction/ai-engine-base` | AI engine base classes |
| `@memberjunction/ng-shared` | Shared Angular utilities |
| `@angular/cdk` | Angular CDK for overlays |

### Peer Dependencies

- `@angular/common` ^21.x
- `@angular/core` ^21.x
- `@angular/platform-browser` ^21.x

## Build

```bash
cd packages/Angular/Generic/agents
npm run build
```

## License

Business Source License 1.1 — see [LICENSE](../../../../LICENSE) for details.
