import { Component } from '@angular/core';
import { MJPublicEndpointEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: Public Endpoints') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjpublicendpoint-form',
    templateUrl: './mjpublicendpoint.form.component.html'
})
export class MJPublicEndpointFormComponent extends BaseFormComponent {
    public record!: MJPublicEndpointEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

