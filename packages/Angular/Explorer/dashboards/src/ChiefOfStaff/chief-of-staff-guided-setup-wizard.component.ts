/**
 * @fileoverview Thin L4A Explorer host delegating Guided Personal Agent Setup
 * to L3A `<mj-agent-guided-setup-wizard>` (`@memberjunction/ng-agents`).
 * @module @memberjunction/ng-dashboards
 */

import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type { GuidedSetupAgentItem } from '@memberjunction/agent-ux-core';
import type { AgentGuidedSetupSaveResult } from '@memberjunction/ng-agents';

export type GuidedSetupAgentOption = GuidedSetupAgentItem;
export type GuidedSetupWizardSaveResult = AgentGuidedSetupSaveResult;

@Component({
    standalone: false,
    selector: 'mj-cos-guided-setup-wizard',
    template: `
        <mj-agent-guided-setup-wizard
            [Provider]="Provider"
            [Visible]="Visible"
            [OwnAgents]="OwnAgents"
            [InitialAgentID]="InitialAgentID"
            [AgentEmailDomain]="AgentEmailDomain"
            (Closed)="Closed.emit()"
            (Completed)="Completed.emit($event)">
        </mj-agent-guided-setup-wizard>
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffGuidedSetupWizardComponent {
    @Input() public Visible = false;
    @Input() public Provider: IMetadataProvider | null = null;
    @Input() public OwnAgents: ReadonlyArray<GuidedSetupAgentOption> = [];
    @Input() public InitialAgentID: string | null = null;
    @Input() public AgentEmailDomain = 'agents.example.org';

    @Output() public readonly Closed = new EventEmitter<void>();
    @Output() public readonly Completed = new EventEmitter<GuidedSetupWizardSaveResult>();
}
