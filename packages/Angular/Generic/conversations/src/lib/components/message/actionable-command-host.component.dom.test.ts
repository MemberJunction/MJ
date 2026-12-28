import { Component, EventEmitter, Input, Output } from '@angular/core';
import { describe, expect, it, vi } from 'vitest';
import { CreateCustomActionableCommand, type CustomActionableCommand, type RequestBindingCommand } from '@memberjunction/ai-core-plus';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseActionableCommandRenderer,
    type ActionableCommandRendererDescriptor,
} from '@memberjunction/ng-base-types';
import {
    ConnectedAccountsWidgetsModule,
    LoadBindingRequestCommandRenderer,
} from '@memberjunction/ng-connected-accounts';
import { RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { ActionableCommandHostComponent } from './actionable-command-host.component';

LoadBindingRequestCommandRenderer();

@Component({
    standalone: true,
    selector: 'test-fpna-scenario-card',
    template: `<div class="test-fpna-card"><span class="label">{{ Command?.label }}</span><button type="button" class="approve" (click)="OnApprove()">Approve</button></div>`,
})
class TestFpnaScenarioCardComponent {
    @Input() Command: CustomActionableCommand | null = null;
    @Output() ContinueRequested = new EventEmitter<{ Prompt: string }>();

    public OnApprove(): void {
        this.ContinueRequested.emit({ Prompt: 'Scenario approved — finalize budget.' });
    }
}

@RegisterClass(BaseActionableCommandRenderer, 'fpna:approve-scenario')
class TestFpnaScenarioRenderer extends BaseActionableCommandRenderer {
    public override ResolveComponent(): ActionableCommandRendererDescriptor {
        return { ComponentType: TestFpnaScenarioCardComponent };
    }
}

describe('ActionableCommandHostComponent (Pluggable UI Registry DOM)', () => {
    it('dynamically mounts built-in request:binding card plugin via @RegisterClass', () => {
        const cmd: RequestBindingCommand = {
            type: 'request:binding',
            label: 'Allow Pepper to access Microsoft 365',
            provider: 'microsoft365',
            requiredScopes: ['Mail.Read', 'Mail.Send'],
            principalType: 'agent',
            principalId: 'agent-pepper',
            principalName: 'Pepper',
            reason: 'Check inbox and send follow-ups.',
        };

        const fixture = RenderComponentFixture(ActionableCommandHostComponent, {
            imports: [ConnectedAccountsWidgetsModule],
            declarations: [ActionableCommandHostComponent],
            inputs: {
                Command: cmd,
                ReadOnly: false,
            },
        });

        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('.mj-brc')).toBeTruthy();
        expect(el.textContent).toContain('Pepper');
        expect(el.textContent).toContain('Send / Write');
    });

    it('dynamically mounts third-party OpenApp plugin cards and forwards ContinueRequested', () => {
        expect(TestFpnaScenarioRenderer).toBeDefined();
        const customCmd: CustomActionableCommand = CreateCustomActionableCommand({
            type: 'fpna:approve-scenario',
            label: 'Approve Q4 Forecast Scenario',
            payload: { scenarioId: 'scen-1' },
        });

        const fixture = RenderComponentFixture(ActionableCommandHostComponent, {
            declarations: [ActionableCommandHostComponent],
            inputs: { Command: customCmd },
        });

        const continueSpy = vi.fn();
        fixture.componentInstance.ContinueRequested.subscribe(continueSpy);

        const el = fixture.nativeElement as HTMLElement;
        expect(el.querySelector('.test-fpna-card')?.textContent).toContain('Approve Q4 Forecast Scenario');
        el.querySelector<HTMLButtonElement>('.approve')?.click();
        expect(continueSpy).toHaveBeenCalledWith({
            Command: customCmd,
            Prompt: 'Scenario approved — finalize budget.',
        });
    });
});
