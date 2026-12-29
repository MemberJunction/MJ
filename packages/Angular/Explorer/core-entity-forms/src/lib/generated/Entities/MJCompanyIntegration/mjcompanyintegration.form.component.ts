import { Component } from '@angular/core';
import { MJCompanyIntegrationEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Company Integrations') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjcompanyintegration-form',
    templateUrl: './mjcompanyintegration.form.component.html'
})
export class MJCompanyIntegrationFormComponent extends BaseFormComponent {
    public record!: MJCompanyIntegrationEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'linkingCoreInfo', sectionName: 'Linking & Core Info', isExpanded: true },
            { sectionKey: 'credentialsTokens', sectionName: 'Credentials & Tokens', isExpanded: true },
            { sectionKey: 'externalSystemMapping', sectionName: 'External System Mapping', isExpanded: true },
            { sectionKey: 'syncScheduling', sectionName: 'Sync Scheduling', isExpanded: true },
            { sectionKey: 'runHistoryMonitoring', sectionName: 'Run History & Monitoring', isExpanded: true },
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJCompanyIntegrationRecordMaps', sectionName: 'Company Integration Record Maps', isExpanded: false },
            { sectionKey: 'mJCompanyIntegrationRuns', sectionName: 'Company Integration Runs', isExpanded: false },
            { sectionKey: 'mJEmployeeCompanyIntegrations', sectionName: 'Employee Company Integrations', isExpanded: false },
            { sectionKey: 'mJLists', sectionName: 'Lists', isExpanded: false },
            { sectionKey: 'mJCompanyIntegrationEntityMaps', sectionName: 'Company Integration Entity Maps', isExpanded: false },
            { sectionKey: 'mJRSUPendingWorks', sectionName: 'RSU Pending Works', isExpanded: false },
            { sectionKey: 'mJCompanyIntegrationObjects', sectionName: 'Company Integration Objects', isExpanded: false }
        ]);
    }
}

