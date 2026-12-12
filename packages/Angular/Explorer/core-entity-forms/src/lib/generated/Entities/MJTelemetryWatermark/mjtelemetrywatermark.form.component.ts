import { Component } from '@angular/core';
import { MJTelemetryWatermarkEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Telemetry Watermarks') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjtelemetrywatermark-form',
    templateUrl: './mjtelemetrywatermark.form.component.html'
})
export class MJTelemetryWatermarkFormComponent extends BaseFormComponent {
    public record!: MJTelemetryWatermarkEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'watermarkDetails', sectionName: 'Watermark Details', isExpanded: true },
            { sectionKey: 'systemMetadata', sectionName: 'System Metadata', isExpanded: false }
        ]);
    }
}

