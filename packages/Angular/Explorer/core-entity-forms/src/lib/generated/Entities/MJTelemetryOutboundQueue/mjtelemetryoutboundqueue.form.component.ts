import { Component } from '@angular/core';
import { MJTelemetryOutboundQueueEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Telemetry Outbound Queues') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjtelemetryoutboundqueue-form',
    templateUrl: './mjtelemetryoutboundqueue.form.component.html'
})
export class MJTelemetryOutboundQueueFormComponent extends BaseFormComponent {
    public record!: MJTelemetryOutboundQueueEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'packageDetails', sectionName: 'Package Details', isExpanded: true },
            { sectionKey: 'deliveryStatus', sectionName: 'Delivery Status', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false },
            { sectionKey: 'mJTelemetryAuditLogs', sectionName: 'Telemetry Audit Logs', isExpanded: false }
        ]);
    }
}

