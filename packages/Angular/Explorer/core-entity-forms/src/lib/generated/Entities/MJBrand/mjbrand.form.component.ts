import { Component } from '@angular/core';
import { MJBrandEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';
import {  } from "@memberjunction/ng-entity-viewer"

@RegisterClass(BaseFormComponent, 'MJ: Brands') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjbrand-form',
    templateUrl: './mjbrand.form.component.html'
})
export class MJBrandFormComponent extends BaseFormComponent {
    public record!: MJBrandEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true },
            { sectionKey: 'mJBrands', sectionName: 'Brands', isExpanded: false },
            { sectionKey: 'mJBrandKits', sectionName: 'Brand Kits', isExpanded: false },
            { sectionKey: 'mJPages', sectionName: 'Pages', isExpanded: false },
            { sectionKey: 'mJPageDomains', sectionName: 'Page Domains', isExpanded: false }
        ]);
    }
}

