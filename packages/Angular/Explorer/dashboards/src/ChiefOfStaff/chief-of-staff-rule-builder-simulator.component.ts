/**
 * @fileoverview Thin L4A Explorer host delegating Channel Policy Rule Builder & Live Simulator
 * to L3A `<mj-agent-rule-builder-simulator>` (`@memberjunction/ng-agents`), which composes
 * MJ's canonical `@memberjunction/filter-core/dom` Filter Builder & Filter Pill Bar.
 * @module @memberjunction/ng-dashboards
 */

import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type {
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
} from '@memberjunction/core-entities';

@Component({
    standalone: false,
    selector: 'mj-chief-of-staff-rule-builder-simulator',
    template: `
        <mj-agent-rule-builder-simulator
            [Provider]="Provider"
            [AgentID]="AgentID"
            [AgentName]="AgentName"
            [PolicyEntity]="PolicyEntity"
            (RulesChanged)="OnRulesChanged()">
        </mj-agent-rule-builder-simulator>
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffRuleBuilderSimulatorComponent {
    @Input() public Provider: IMetadataProvider | null = null;
    @Input() public AgentID: string | null = null;
    @Input() public AgentName = '';
    @Input() public IsOwnedDerived = false;
    @Input() public PolicyEntity: MJAIAgentUserPolicyEntity | null = null;
    @Input() public PolicyChannelRows: ReadonlyArray<MJAIAgentUserPolicyCommunicationChannelEntity> = [];

    @Output() public readonly RulesChanged = new EventEmitter<void>();
    @Output() public readonly RulesUpdated = new EventEmitter<void>();
    @Output() public readonly BannerMessage = new EventEmitter<{ Style: 'success' | 'error' | 'info'; Text: string }>();

    public OnRulesChanged(): void {
        this.RulesChanged.emit();
        this.RulesUpdated.emit();
    }
}
