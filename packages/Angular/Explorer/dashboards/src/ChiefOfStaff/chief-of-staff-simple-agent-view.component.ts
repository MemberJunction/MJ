/**
 * @fileoverview Thin L4A Explorer host wrapper delegating 100% of Agent Simple Overview
 * rendering and Remote Operations to L3A `<mj-agent-simple-overview>` (`@memberjunction/ng-agents`),
 * backed by L0/L1 `@memberjunction/agent-ux-core/dom`.
 * @module @memberjunction/ng-dashboards
 */

import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type {
    MJAIAgentUserPolicyCommunicationChannelEntity,
    MJAIAgentUserPolicyEntity,
} from '@memberjunction/core-entities';
import type { AgentSimpleOverviewInboxAccount } from '@memberjunction/ng-agents';
import type { AgentWorkspaceSubTab } from './chief-of-staff-agent-context';

export type SimpleAgentInboxSummary = AgentSimpleOverviewInboxAccount;

@Component({
    standalone: false,
    selector: 'mj-chief-of-staff-simple-agent-view',
    template: `
        <mj-agent-simple-overview
            [Provider]="Provider"
            [AgentID]="AgentID"
            [AgentName]="AgentName"
            [AgentEmail]="AgentEmail"
            [IsOwnedDerived]="IsOwnedDerived"
            [PolicyEntity]="PolicyEntity"
            [PendingApprovalCount]="PendingApprovalCount"
            [IsPaused]="IsPaused"
            [IsTogglingPause]="IsTogglingPause"
            [RequireApprovalForExternalComms]="RequireApprovalForExternalComms"
            (OpenInboxRequested)="OpenInboxRequested.emit($event)"
            (OpenAdvancedTabRequested)="OnAdvancedTab($event)"
            (TogglePauseRequested)="TogglePauseRequested.emit()"
            (AgentInboxAccountResolved)="AgentInboxAccountResolved.emit($event)"
            (EmailSaved)="EmailSaved.emit($event)"
            (RulesUpdated)="RulesUpdated.emit()"
            (BannerMessage)="BannerMessage.emit($event)">
        </mj-agent-simple-overview>
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class ChiefOfStaffSimpleAgentViewComponent {
    @Input() public Provider!: IMetadataProvider;
    @Input() public AgentID: string | null = null;
    @Input() public AgentName = '';
    @Input() public AgentEmail: string | null = null;
    @Input() public IsOwnedDerived = false;
    @Input() public PolicyEntity: MJAIAgentUserPolicyEntity | null = null;
    @Input() public PolicyChannelRows: ReadonlyArray<MJAIAgentUserPolicyCommunicationChannelEntity> = [];
    @Input() public PendingApprovalCount = 0;
    @Input() public IsPaused = false;
    @Input() public IsTogglingPause = false;
    @Input() public RequireApprovalForExternalComms = true;

    @Output() public OpenInboxRequested = new EventEmitter<string>();
    @Output() public OpenAdvancedTabRequested = new EventEmitter<AgentWorkspaceSubTab>();
    @Output() public TogglePauseRequested = new EventEmitter<void>();
    @Output() public AgentInboxAccountResolved = new EventEmitter<SimpleAgentInboxSummary | null>();
    @Output() public EmailSaved = new EventEmitter<string>();
    @Output() public RulesUpdated = new EventEmitter<void>();
    @Output() public BannerMessage = new EventEmitter<{ Style: 'success' | 'error' | 'info'; Text: string }>();

    public OnAdvancedTab(tab: 'activity' | 'persona' | 'policies' | 'rules-simulator'): void {
        this.OpenAdvancedTabRequested.emit(tab as AgentWorkspaceSubTab);
    }
}
