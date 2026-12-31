/**
 * @fileoverview Thin L4A Explorer host delegating Scoped Agent Setup Helper
 * to L3A `<mj-agent-setup-helper>` (`@memberjunction/ng-agents`).
 * @module @memberjunction/ng-dashboards
 */

import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { AgentSetupDraftProposal } from '@memberjunction/ai-core-plus';
import type { IMetadataProvider } from '@memberjunction/core';

@Component({
    standalone: false,
    selector: 'mj-cos-setup-helper-panel',
    template: `
        <mj-agent-setup-helper
            [Provider]="Provider"
            [Visible]="Visible"
            [SelectedAgentID]="SelectedAgentID"
            [SelectedAgentName]="SelectedAgentName"
            [ActivePage]="ActivePage"
            (Closed)="Closed.emit()"
            (ApplyDraftRequested)="ApplyDraftRequested.emit($event)">
        </mj-agent-setup-helper>
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffSetupHelperPanelComponent {
    @Input() public Visible = false;
    @Input() public Provider: IMetadataProvider | null = null;
    @Input() public SelectedAgentID: string | null = null;
    @Input() public SelectedAgentName: string | null = null;
    @Input() public ActivePage = 'My Agents';

    @Output() public readonly Closed = new EventEmitter<void>();
    @Output() public readonly ApplyDraftRequested = new EventEmitter<AgentSetupDraftProposal>();
}
