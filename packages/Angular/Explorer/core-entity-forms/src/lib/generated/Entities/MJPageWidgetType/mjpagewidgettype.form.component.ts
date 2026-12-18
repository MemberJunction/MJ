import { Component } from '@angular/core';
import { MJPageWidgetTypeEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Page Widget Types') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjpagewidgettype-form',
    templateUrl: './mjpagewidgettype.form.component.html'
})
export class MJPageWidgetTypeFormComponent extends BaseFormComponent {
    public record!: MJPageWidgetTypeEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

