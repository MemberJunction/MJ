/**
 * @fileoverview Thin L4A Explorer resource host for Turnkey Communications Setup.
 * Owns ONLY `BaseResourceComponent` registration + `NotifyLoadComplete()`; delegates
 * all rendering and Remote Operations to L3A `<mj-comms-turnkey-setup>` (`@memberjunction/ng-agents`).
 * @module @memberjunction/ng-dashboards
 */

import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RegisterClass } from '@memberjunction/global';
import { BaseResourceComponent } from '@memberjunction/ng-shared';

@RegisterClass(BaseResourceComponent, 'CommunicationsTurnkeySetupResource')
@Component({
    standalone: false,
    selector: 'mj-comms-turnkey-setup-resource',
    template: `
        <mj-comms-turnkey-setup
            [Provider]="ProviderToUse"
            (Loaded)="NotifyLoadComplete()">
        </mj-comms-turnkey-setup>
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class CommunicationsTurnkeySetupResourceComponent extends BaseResourceComponent {
    public async GetResourceDisplayName(): Promise<string> {
        return 'Communications Setup';
    }
    public async GetResourceIconClass(): Promise<string> {
        return 'fa-solid fa-tower-broadcast';
    }
}

export function LoadCommunicationsTurnkeySetupResource(): void {
    // Tree-shaking anchor for @RegisterClass(BaseResourceComponent, 'CommunicationsTurnkeySetupResource')
}
