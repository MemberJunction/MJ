import { Component } from '@angular/core';
import { MJCredentialEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Credentials') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjcredential-form',
    templateUrl: './mjcredential.form.component.html'
})
export class MJCredentialFormComponent extends BaseFormComponent {
    public record!: MJCredentialEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'classification', sectionName: 'Classification', isExpanded: true },
            { sectionKey: 'basicInformation', sectionName: 'Basic Information', isExpanded: true },
            { sectionKey: 'accessDetails', sectionName: 'Access Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJOAuthTokens', sectionName: 'O Auth Tokens', isExpanded: false },
            { sectionKey: 'mJSearchProviders', sectionName: 'Search Providers', isExpanded: false },
            { sectionKey: 'mJFileStorageAccounts', sectionName: 'File Storage Accounts', isExpanded: false },
            { sectionKey: 'mJMCPServerConnections', sectionName: 'MCP Server Connections', isExpanded: false },
            { sectionKey: 'mJVectorDatabases', sectionName: 'Vector Databases', isExpanded: false },
            { sectionKey: 'mJAICredentialBindings', sectionName: 'AI Credential Bindings', isExpanded: false },
            { sectionKey: 'mJCompanyIntegrations', sectionName: 'Company Integrations', isExpanded: false },
            { sectionKey: 'mJSignatureAccounts', sectionName: 'Signature Accounts', isExpanded: false },
            { sectionKey: 'mJExternalDataSources', sectionName: 'External Data Sources', isExpanded: false },
            { sectionKey: 'mJAIAgentCredentials', sectionName: 'AI Agent Credentials', isExpanded: false },
            { sectionKey: 'mJAuthenticationProviders', sectionName: 'Authentication Providers', isExpanded: false },
            { sectionKey: 'mJWebSearchProviders', sectionName: 'Web Search Providers', isExpanded: false },
            { sectionKey: 'mJWorkQueueTransports', sectionName: 'Work Queue Transports', isExpanded: false },
            { sectionKey: 'mJCommunicationProviders', sectionName: 'Communication Providers', isExpanded: false },
            { sectionKey: 'mJCommunicationSendingDomains', sectionName: 'Communication Sending Domains', isExpanded: false },
            { sectionKey: 'mJCommunicationSenders', sectionName: 'Communication Senders', isExpanded: false },
            { sectionKey: 'mJCommunicationSubscriptions', sectionName: 'Communication Subscriptions', isExpanded: false },
            { sectionKey: 'mJMeetingProviders', sectionName: 'Meeting Providers', isExpanded: false },
            { sectionKey: 'mJUserConnectedAccountTypes', sectionName: 'User Connected Account Types', isExpanded: false },
            { sectionKey: 'mJMeetingProviderAccounts', sectionName: 'Meeting Provider Accounts', isExpanded: false },
            { sectionKey: 'mJTelemetryConfigs', sectionName: 'Telemetry Configs', isExpanded: false },
            { sectionKey: 'mJMessagingApps', sectionName: 'Messaging Apps', isExpanded: false },
            { sectionKey: 'mJInboxAccounts', sectionName: 'Inbox Accounts', isExpanded: false },
            { sectionKey: 'mJAIVendorAgreementCredentials', sectionName: 'AI Vendor Agreement Credentials', isExpanded: false },
            { sectionKey: 'mJAIPromptRuns', sectionName: 'AI Prompt Runs', isExpanded: false }
        ]);
    }
}

