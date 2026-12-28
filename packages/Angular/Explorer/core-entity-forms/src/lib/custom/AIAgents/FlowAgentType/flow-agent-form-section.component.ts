import { Component, ChangeDetectorRef, Injector, inject } from '@angular/core';
import { BaseFormSectionComponent } from '@memberjunction/ng-base-forms';
import { RegisterClass } from '@memberjunction/global';
import { NavigationService } from '@memberjunction/ng-shared';
import { MJAIAgentEntityExtended } from '@memberjunction/ai-core-plus';

/** The form is a read-only view of the live graph. All edits share the Studio draft. */
@Component({
  standalone: false,
    selector: 'mj-flow-agent-form-section',
    templateUrl: './flow-agent-form-section.component.html',
    styleUrls: ['./flow-agent-form-section.component.css']
})
@RegisterClass(BaseFormSectionComponent, 'AI Agents.FlowAgentSection')
export class FlowAgentFormSectionComponent extends BaseFormSectionComponent {
    /** Whether the flow editor is in full-screen mode */
    public IsFullScreen = false;

    private readonly injector = inject(Injector);
    public OpenError = '';

    public async EditDraft(): Promise<void> {
        const navigation = this.injector.get(NavigationService);
        const app = navigation.AppManager.GetAppByName('Workflows');
        if (!app || !this.AgentID || !(await navigation.SwitchToApp(app.ID, 'Workflows', {workflow:this.AgentID,tab:'canvas'}))) {
            this.OpenError = 'Workflow Studio is unavailable. Check your Workflows app access.';
            this.cdr.markForCheck();
        }
    }

    public get AgentID(): string | null {
        return this.record && 'ID' in this.record ? (this.record as MJAIAgentEntityExtended).ID : null;
    }

    constructor(private cdr: ChangeDetectorRef) {
        super();
    }

    public OnFullScreenToggled(fullScreen: boolean): void {
        this.IsFullScreen = fullScreen;
        this.cdr.detectChanges();
    }
}
