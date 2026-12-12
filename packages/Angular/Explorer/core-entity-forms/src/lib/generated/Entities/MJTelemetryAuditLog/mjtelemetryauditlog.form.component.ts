import { Component } from '@angular/core';
import { MJTelemetryAuditLogEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Telemetry Audit Logs') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjtelemetryauditlog-form',
    templateUrl: './mjtelemetryauditlog.form.component.html'
})
export class MJTelemetryAuditLogFormComponent extends BaseFormComponent {
    public record!: MJTelemetryAuditLogEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'deliveryDetails', sectionName: 'Delivery Details', isExpanded: true },
            { sectionKey: 'payloadInformation', sectionName: 'Payload Information', isExpanded: true },
            { sectionKey: 'statusAndTiming', sectionName: 'Status and Timing', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

