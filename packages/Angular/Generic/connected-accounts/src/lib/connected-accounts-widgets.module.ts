import { CommonModule } from '@angular/common';
import { NgModule } from '@angular/core';
import { MJDialogComponent } from '@memberjunction/ng-ui-components';
import { BindingRequestCardComponent } from './binding-request-card.component';
import { LoadBindingRequestCommandRenderer } from './binding-request-command-renderer';
import { BindingRequestDialogComponent } from './binding-request-dialog.component';
import { BindingRequestDrawerComponent } from './binding-request-drawer.component';
import { MJConnectAccountDialogComponent } from './connect-account-dialog/connect-account-dialog.component';

/**
 * Generic L2 Angular module exporting all Connected Accounts Binding Request widgets
 * (`<mj-binding-request-card>`, `<mj-binding-request-dialog>`, `<mj-binding-request-drawer>`,
 * and `<mj-connect-account-dialog>`) and registering the `'request:binding'` inline actionable command plugin renderer.
 */
@NgModule({
    declarations: [
        BindingRequestCardComponent,
        BindingRequestDialogComponent,
        BindingRequestDrawerComponent,
    ],
    imports: [CommonModule, MJDialogComponent, MJConnectAccountDialogComponent],
    exports: [
        BindingRequestCardComponent,
        BindingRequestDialogComponent,
        BindingRequestDrawerComponent,
        MJConnectAccountDialogComponent,
    ],
})
export class ConnectedAccountsWidgetsModule {
    constructor() {
        LoadBindingRequestCommandRenderer();
    }
}
