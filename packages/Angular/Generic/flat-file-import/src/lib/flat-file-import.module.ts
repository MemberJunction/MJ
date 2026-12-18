import { NgModule } from '@angular/core';
import { FlatFileImportWizardWidgetComponent } from './flat-file-import-wizard.component';

/**
 * Convenience NgModule re-exporting the standalone {@link FlatFileImportWizardWidgetComponent}
 * for NgModule-based MemberJunction applications.
 */
@NgModule({
  imports: [FlatFileImportWizardWidgetComponent],
  exports: [FlatFileImportWizardWidgetComponent],
})
export class FlatFileImportModule {}
