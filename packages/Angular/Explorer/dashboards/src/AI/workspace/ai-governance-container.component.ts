import { Component, ChangeDetectionStrategy } from '@angular/core';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { AIWorkspaceSection, BaseAIWorkspaceContainerComponent } from './base-ai-workspace-container.component';

/**
 * AI App — Group 2: Govern (Flagship AI Governance & Privacy Hub).
 * Powered by the AI Vendor Agreements & Privacy Metadata entities (`MJ#8677`)
 * and live `AIPrivacyPolicyEvaluator`.
 */
@RegisterClass(BaseResourceComponent, 'AIGovernanceResource')
@Component({
    standalone: false,
    selector: 'mj-ai-governance-container',
    templateUrl: './ai-workspace-container.component.html',
    styleUrls: ['./ai-workspace-container.component.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIGovernanceContainerComponent extends BaseAIWorkspaceContainerComponent {
    public readonly GroupKey = 'govern';
    public readonly GroupTitle = 'Govern';
    public readonly GroupIcon = 'fa-solid fa-shield-halved';

    public readonly Sections: ReadonlyArray<AIWorkspaceSection> = [
        {
            Id: 'agreements',
            Aliases: ['vendor-agreements', 'terms'],
            Group: 'Policies & Contracts',
            Label: 'Vendor Agreements & Terms',
            Icon: 'fa-solid fa-file-contract',
            Description: 'Standard vs. Custom vendor agreements and append-only effective-dated privacy terms',
            DriverClass: 'AIGovernanceAgreementsResource',
        },
        {
            Id: 'requirements',
            Aliases: ['privacy-requirements', 'policies'],
            Group: 'Policies & Contracts',
            Label: 'Privacy Requirements',
            Icon: 'fa-solid fa-shield-halved',
            Description: 'Reusable privacy policies and interactive monotonic inheritance visualizer',
            DriverClass: 'AIGovernanceRequirementsResource',
        },
        {
            Id: 'credentials',
            Aliases: ['credential-bindings', 'keys'],
            Group: 'Policies & Contracts',
            Label: 'Credential Bindings',
            Icon: 'fa-solid fa-key',
            Description: 'Bind MJ: Credentials to vendor agreements and review env-var fallback transparency',
            DriverClass: 'AIGovernanceCredentialsResource',
        },
        {
            Id: 'simulator',
            Aliases: ['policy-simulator', 'simulate'],
            Group: 'Verification & Audit',
            Label: 'Policy Simulator',
            Icon: 'fa-solid fa-play',
            Description: 'Live 6-step AIPrivacyPolicyEvaluator dry-run with remediation hints and failover preview',
            Badge: 'Live',
            DriverClass: 'AIGovernanceSimulatorResource',
        },
        {
            Id: 'redaction',
            Aliases: ['redaction-modes', 'pii'],
            Group: 'Verification & Audit',
            Label: 'Redaction Modes',
            Icon: 'fa-solid fa-eye-slash',
            Description: 'Manage MJ: Redaction Modes plugins applied by PIIEgressInterceptor',
            DriverClass: 'AIGovernanceRedactionResource',
        },
        {
            Id: 'audit',
            Aliases: ['compliance-audit', 'audit-log'],
            Group: 'Verification & Audit',
            Label: 'Compliance Audit',
            Icon: 'fa-solid fa-clipboard-check',
            Description: 'Inspect governed AIPromptRun records and PrivacyEvaluationJSON snapshots',
            DriverClass: 'AIGovernanceAuditResource',
        },
    ];
}

export function LoadAIGovernanceContainer(): void {
    // Tree-shaking prevention
}
