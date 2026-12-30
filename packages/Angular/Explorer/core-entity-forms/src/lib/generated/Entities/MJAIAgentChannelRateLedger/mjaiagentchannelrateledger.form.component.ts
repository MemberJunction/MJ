import { Component } from '@angular/core';
import { MJAIAgentChannelRateLedgerEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import { BaseFormComponent } from '@memberjunction/ng-base-forms';

@RegisterClass(BaseFormComponent, 'MJ: AI Agent Channel Rate Ledgers') // Tell MemberJunction about this class
@Component({
    standalone: false,
    selector: 'gen-mjaiagentchannelrateledger-form',
    templateUrl: './mjaiagentchannelrateledger.form.component.html'
})
export class MJAIAgentChannelRateLedgerFormComponent extends BaseFormComponent {
    public record!: MJAIAgentChannelRateLedgerEntity;

    override async ngOnInit() {
        await super.ngOnInit();
        this.initSections([
            { sectionKey: 'details', sectionName: 'Details', isExpanded: true }
        ]);
    }
}

