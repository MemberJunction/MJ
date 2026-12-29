import { Component } from '@angular/core';
import { MJTelemetryConfigEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Telemetry Configs') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjtelemetryconfig-form',
    templateUrl: './mjtelemetryconfig.form.component.html'
})
export class MJTelemetryConfigFormComponent extends BaseFormComponent {
    public record!: MJTelemetryConfigEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'telemetryConfiguration', sectionName: 'Telemetry Configuration', isExpanded: true },
            { sectionKey: 'securityAndCredentials', sectionName: 'Security and Credentials', isExpanded: true },
            { sectionKey: 'auditAndHistory', sectionName: 'Audit and History', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

