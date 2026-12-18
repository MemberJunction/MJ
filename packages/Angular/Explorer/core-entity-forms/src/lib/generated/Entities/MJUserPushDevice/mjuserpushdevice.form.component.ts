import { Component } from '@angular/core';
import { MJUserPushDeviceEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: User Push Devices') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjuserpushdevice-form',
    templateUrl: './mjuserpushdevice.form.component.html'
})
export class MJUserPushDeviceFormComponent extends BaseFormComponent {
    public record!: MJUserPushDeviceEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

