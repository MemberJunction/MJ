import { Component } from '@angular/core';
import { MJRoleEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Roles') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjrole-form',
    templateUrl: './mjrole.form.component.html'
})
export class MJRoleFormComponent extends BaseFormComponent {
    public record!: MJRoleEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'coreRoleDetails', sectionName: 'Core Role Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJAuthorizationRoles', sectionName: 'Authorization Roles', isExpanded: false },
            { sectionKey: 'mJEmployeeRoles', sectionName: 'Employee Roles', isExpanded: false },
            { sectionKey: 'mJEntityPermissions', sectionName: 'Entity Permissions', isExpanded: false },
            { sectionKey: 'mJQueryPermissions', sectionName: 'Query Permissions', isExpanded: false },
            { sectionKey: 'mJUserRoles', sectionName: 'User Roles', isExpanded: false },
            { sectionKey: 'mJApplicationRoles', sectionName: 'Application Roles', isExpanded: false },
            { sectionKey: 'mJFileStorageAccountPermissions', sectionName: 'File Storage Account Permissions', isExpanded: false },
            { sectionKey: 'mJMCPServerConnectionPermissions', sectionName: 'MCP Server Connection Permissions', isExpanded: false },
            { sectionKey: 'mJResourcePermissions', sectionName: 'Resource Permissions', isExpanded: false },
            { sectionKey: 'mJAIAgentPermissions', sectionName: 'AI Agent Permissions', isExpanded: false },
            { sectionKey: 'mJSearchScopePermissions', sectionName: 'Search Scope Permissions', isExpanded: false },
            { sectionKey: 'mJEntityFormOverrides', sectionName: 'Entity Form Overrides', isExpanded: false },
            { sectionKey: 'mJMagicLinkInviteRoles', sectionName: 'Magic Link Invite Roles', isExpanded: false },
            { sectionKey: 'mJMagicLinkInvites', sectionName: 'Magic Link Invites', isExpanded: false },
            { sectionKey: 'mJAISkillPermissions', sectionName: 'AI Skill Permissions', isExpanded: false },
            { sectionKey: 'mJConversationWidgetInstances', sectionName: 'Conversation Widget Instances', isExpanded: false },
            { sectionKey: 'mJEntityFieldPermissions', sectionName: 'Entity Field Permissions', isExpanded: false },
            { sectionKey: 'mJEntityFormContributions', sectionName: 'Entity Form Contributions', isExpanded: false },
            { sectionKey: 'mJCommunicationSenderPermissions', sectionName: 'Communication Sender Permissions', isExpanded: false },
            { sectionKey: 'mJGraphPermissions', sectionName: 'Graph Permissions', isExpanded: false },
            { sectionKey: 'mJTourOverrides', sectionName: 'Tour Overrides', isExpanded: false },
            { sectionKey: 'mJGraphMetricTriggers', sectionName: 'Graph Metric Triggers', isExpanded: false },
            { sectionKey: 'mJTourSurfaces', sectionName: 'Tour Surfaces', isExpanded: false },
            { sectionKey: 'mJInboxGovernancePolicies', sectionName: 'Inbox Governance Policies', isExpanded: false },
            { sectionKey: 'mJRecordDigestTypesReaderRoleID', sectionName: 'Record Digest Types (Reader Role ID)', isExpanded: false },
            { sectionKey: 'mJRecordDigestTypesBuilderRoleID', sectionName: 'Record Digest Types (Builder Role ID)', isExpanded: false }
        ]);
    }
}

