import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, Output, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AgGridAngular } from 'ag-grid-angular';
import type { ColDef, GridOptions, RowClickedEvent } from 'ag-grid-community';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective } from '@memberjunction/ng-ui-components';
import { UUIDsEqual } from '@memberjunction/global';
import type {
  MJCommunicationPrincipalEntity,
  MJCommunicationSuppressionPolicyEntity,
  MJEntityCommunicationMessageTypeEntity,
} from '@memberjunction/core-entities';
import { CommsGridTheme, OpenCommsEntityRecord, type CommsAdminLoadedMetadata } from './communications-admin.types';

export interface PrincipalSlotMappingForm {
  FullName: string;
  Jurisdiction: string;
  Timezone: string;
  PreferredLanguage: string;
  IsExistingCustomer: string;
}

@Component({
  selector: 'mj-comms-policies-principals-tab',
  standalone: true,
  imports: [FormsModule, MJAlertComponent, MJButtonDirective, AgGridAngular],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./communications-admin.css'],
  template: `
    <div class="comms-card">
      <div class="comms-card-header">
        <div>
          <h3 class="comms-card-title">Suppression Policies</h3>
          <p class="comms-card-subtitle">Automatic reputation protection (including SoftBounceThresholdPolicy).</p>
        </div>
        @if (SelectedPolicy) {
          <div class="comms-actions-row">
            <button type="button" mjButton variant="outline" size="sm" (click)="OpenPolicyForm(SelectedPolicy)">
              Edit in Form
            </button>
            <button type="button" mjButton variant="primary" size="sm" (click)="TogglePolicyStatus(SelectedPolicy)">
              {{ SelectedPolicy.Status === 'Active' ? 'Disable' : 'Activate' }}
            </button>
          </div>
        }
      </div>

      <ag-grid-angular
        [theme]="GridTheme"
        [columnDefs]="PolicyCols"
        [gridOptions]="GridOptions"
        [rowData]="Metadata?.SuppressionPolicies ?? []"
        (rowClicked)="OnPolicyRowClicked($event)"
      />
    </div>

    <div class="comms-card">
      <div class="comms-card-header">
        <div>
          <h3 class="comms-card-title">Unregistered Entity Message Types</h3>
          <p class="comms-card-subtitle">Register EntityCommunicationMessageType rows as Principals.</p>
        </div>
        @if (SelectedEntityMessageType) {
          <button type="button"
            mjButton
            variant="primary"
            size="sm"
            [disabled]="IsBusy(SelectedEntityMessageType.ID)"
            (click)="RegisterAsPrincipal(SelectedEntityMessageType)"
          >
            {{ IsBusy(SelectedEntityMessageType.ID) ? 'Registering…' : 'Register as Principal' }}
          </button>
        }
      </div>

      @if (UnregisteredEntityMessageTypes.length > 0) {
        <ag-grid-angular
          [theme]="GridTheme"
          [columnDefs]="EntityMessageTypeCols"
          [gridOptions]="GridOptions"
          [rowData]="UnregisteredEntityMessageTypes"
          (rowClicked)="OnEntityMessageTypeRowClicked($event)"
        />
      } @else {
        <p class="comms-card-subtitle">All Entity Communication Message Types are registered as Principals.</p>
      }
      @if (ErrorMessage) {
        <mj-alert class="comms-alert" Variant="error" Size="sm" [Message]="ErrorMessage" />
      }
      @if (StatusMessage) {
        <mj-alert class="comms-alert" Variant="success" Size="sm" [Message]="StatusMessage" />
      }
    </div>

    <div class="comms-card">
      <div class="comms-card-header">
        <div>
          <h3 class="comms-card-title">Communication Principals &amp; Slot Mapping</h3>
          <p class="comms-card-subtitle">Map entity fields to compliance principal attributes (FullName, Jurisdiction, Timezone, Language, Existing Customer).</p>
        </div>
        @if (HighlightedPrincipal) {
          <button type="button" mjButton variant="outline" size="sm" (click)="EditSlots(HighlightedPrincipal)">
            Configure Slots
          </button>
        }
      </div>

      <ag-grid-angular
        [theme]="GridTheme"
        [columnDefs]="PrincipalCols"
        [gridOptions]="GridOptions"
        [rowData]="Metadata?.Principals ?? []"
        (rowClicked)="OnPrincipalRowClicked($event)"
      />

      @if (SelectedPrincipal) {
        <div class="comms-slot-editor" style="margin-top: 16px; padding-top: 16px; border-top: 1px solid var(--mj-border-default);">
          <h4 class="comms-card-title" style="margin-bottom: 12px;">Slot Mapping for {{ SelectedPrincipal.Name }}</h4>
          <div class="comms-form-grid">
            <label class="comms-field">
              <span>FullName Field</span>
              <input class="mj-input" type="text" [(ngModel)]="SlotForm.FullName" placeholder="FullName" />
            </label>
            <label class="comms-field">
              <span>Jurisdiction Field</span>
              <input class="mj-input" type="text" [(ngModel)]="SlotForm.Jurisdiction" placeholder="Country or State" />
            </label>
            <label class="comms-field">
              <span>Timezone Field</span>
              <input class="mj-input" type="text" [(ngModel)]="SlotForm.Timezone" placeholder="Timezone" />
            </label>
            <label class="comms-field">
              <span>PreferredLanguage Field</span>
              <input class="mj-input" type="text" [(ngModel)]="SlotForm.PreferredLanguage" placeholder="PreferredLanguage" />
            </label>
            <label class="comms-field">
              <span>IsExistingCustomer Field</span>
              <input class="mj-input" type="text" [(ngModel)]="SlotForm.IsExistingCustomer" placeholder="IsExistingCustomer" />
            </label>
          </div>
          <div class="comms-actions-row" style="margin-top: 12px;">
            <button type="button" mjButton variant="primary" size="sm" [disabled]="IsBusy(SelectedPrincipal.ID)" (click)="SaveSlots()">
              {{ IsBusy(SelectedPrincipal.ID) ? 'Saving…' : 'Save Slot Mapping' }}
            </button>
            <button type="button" mjButton variant="outline" size="sm" (click)="CancelSlotEdit()">
              Cancel
            </button>
          </div>
        </div>
      }
    </div>
  `,
})
export class CommsPoliciesPrincipalsTabComponent extends BaseAngularComponent {
  private readonly cdr = inject(ChangeDetectorRef);
  private _metadata: CommsAdminLoadedMetadata | null = null;

  public SelectedPolicy: MJCommunicationSuppressionPolicyEntity | null = null;
  public SelectedEntityMessageType: MJEntityCommunicationMessageTypeEntity | null = null;

  public readonly GridTheme = CommsGridTheme();
  public readonly GridOptions: GridOptions = {
    domLayout: 'autoHeight',
    suppressCellFocus: true,
    rowSelection: { mode: 'singleRow' },
  };
  public readonly PolicyCols: ColDef[] = [
    { field: 'Name', headerName: 'Name', flex: 2 },
    { field: 'DriverClass', headerName: 'Driver', flex: 2 },
    { field: 'Parameters', headerName: 'Parameters', flex: 2 },
    { field: 'Status', headerName: 'Status', flex: 1 },
  ];
  public readonly PrincipalCols: ColDef[] = [
    { field: 'Name', headerName: 'Name', flex: 2 },
    { field: 'Entity', headerName: 'Entity', flex: 2 },
    { field: 'DriverClass', headerName: 'Driver', flex: 2 },
    { field: 'Status', headerName: 'Status', flex: 1 },
  ];
  /** The principal row clicked in the grid; slot editing opens from the header button. */
  public HighlightedPrincipal: MJCommunicationPrincipalEntity | null = null;
  public readonly EntityMessageTypeCols: ColDef[] = [
    { field: 'Entity', headerName: 'Entity', flex: 2 },
    { field: 'BaseMessageType', headerName: 'Message Type', flex: 2 },
  ];

  public OnPolicyRowClicked(event: RowClickedEvent): void {
    this.SelectedPolicy = (event.data as MJCommunicationSuppressionPolicyEntity | undefined) ?? null;
    this.cdr.markForCheck();
  }

  public OnPrincipalRowClicked(event: RowClickedEvent): void {
    this.HighlightedPrincipal = (event.data as MJCommunicationPrincipalEntity | undefined) ?? null;
    this.cdr.markForCheck();
  }

  public OnEntityMessageTypeRowClicked(event: RowClickedEvent): void {
    this.SelectedEntityMessageType = (event.data as MJEntityCommunicationMessageTypeEntity | undefined) ?? null;
    this.cdr.markForCheck();
  }

  public OpenPolicyForm(policy: MJCommunicationSuppressionPolicyEntity): void {
    OpenCommsEntityRecord('MJ: Communication Suppression Policies', policy.ID);
  }

  @Input()
  public set Metadata(value: CommsAdminLoadedMetadata | null) {
    this._metadata = value;
    this.UnregisteredEntityMessageTypes = (value?.EntityCommMessageTypes ?? []).filter(
      (t) => !t.CommunicationPrincipalID,
    );
  }
  public get Metadata(): CommsAdminLoadedMetadata | null {
    return this._metadata;
  }

  @Output() public RefreshRequested = new EventEmitter<void>();

  public IsBusy(id: string): boolean {
    return UUIDsEqual(this.BusyId, id);
  }

  public UnregisteredEntityMessageTypes: MJEntityCommunicationMessageTypeEntity[] = [];
  public SelectedPrincipal: MJCommunicationPrincipalEntity | null = null;
  public SlotForm: PrincipalSlotMappingForm = {
    FullName: '',
    Jurisdiction: '',
    Timezone: '',
    PreferredLanguage: '',
    IsExistingCustomer: '',
  };
  public BusyId: string | null = null;
  public ErrorMessage = '';
  public StatusMessage = '';

  public EditSlots(principal: MJCommunicationPrincipalEntity): void {
    this.SelectedPrincipal = principal;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    let slots: Partial<PrincipalSlotMappingForm> = {};
    if (principal.Configuration) {
      try {
        const parsed = JSON.parse(principal.Configuration) as { Slots?: Partial<PrincipalSlotMappingForm> };
        slots = parsed.Slots ?? {};
      } catch {
        slots = {};
      }
    }
    this.SlotForm = {
      FullName: slots.FullName ?? '',
      Jurisdiction: slots.Jurisdiction ?? '',
      Timezone: slots.Timezone ?? '',
      PreferredLanguage: slots.PreferredLanguage ?? '',
      IsExistingCustomer: slots.IsExistingCustomer ?? '',
    };
    this.cdr.markForCheck();
  }

  public CancelSlotEdit(): void {
    this.SelectedPrincipal = null;
    this.cdr.markForCheck();
  }

  public async SaveSlots(): Promise<void> {
    const principal = this.SelectedPrincipal;
    if (!principal) return;
    this.BusyId = principal.ID;
    this.ErrorMessage = '';
    this.StatusMessage = '';
    this.cdr.markForCheck();

    const previousConfiguration = principal.Configuration;
    try {
      let existingConfig: { [key: string]: string | number | boolean | null | object } = {};
      if (principal.Configuration) {
        try {
          const parsed = JSON.parse(principal.Configuration) as { [key: string]: string | number | boolean | null | object } | null;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            existingConfig = parsed;
          }
        } catch {
          existingConfig = {};
        }
      }

      const slots: Record<string, string> = {};
      if (this.SlotForm.FullName.trim()) slots['FullName'] = this.SlotForm.FullName.trim();
      if (this.SlotForm.Jurisdiction.trim()) slots['Jurisdiction'] = this.SlotForm.Jurisdiction.trim();
      if (this.SlotForm.Timezone.trim()) slots['Timezone'] = this.SlotForm.Timezone.trim();
      if (this.SlotForm.PreferredLanguage.trim()) slots['PreferredLanguage'] = this.SlotForm.PreferredLanguage.trim();
      if (this.SlotForm.IsExistingCustomer.trim()) slots['IsExistingCustomer'] = this.SlotForm.IsExistingCustomer.trim();

      existingConfig['Slots'] = slots;
      principal.Configuration = JSON.stringify(existingConfig, null, 2);
      if (!(await principal.Save())) {
        throw new Error(principal.LatestResult?.CompleteMessage || 'Failed to save slot mapping.');
      }
      this.StatusMessage = `Saved slot mapping for ${principal.Name}.`;
      this.SelectedPrincipal = null;
      this.RefreshRequested.emit();
    } catch (err) {
      // Put back what is persisted so the grid does not show a mapping that was never saved.
      principal.Configuration = previousConfiguration;
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to save slot mapping.';
    } finally {
      this.BusyId = null;
      this.cdr.markForCheck();
    }
  }

  public async TogglePolicyStatus(policy: MJCommunicationSuppressionPolicyEntity): Promise<void> {
    this.ErrorMessage = '';
    const previousStatus = policy.Status;
    try {
      policy.Status = policy.Status === 'Active' ? 'Disabled' : 'Active';
      if (!(await policy.Save())) {
        policy.Status = previousStatus;
        throw new Error(policy.LatestResult?.CompleteMessage || 'Failed to update policy.');
      }
      this.RefreshRequested.emit();
    } catch (err) {
      policy.Status = previousStatus;
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to update policy.';
      this.cdr.markForCheck();
    }
  }

  public async RegisterAsPrincipal(item: MJEntityCommunicationMessageTypeEntity): Promise<void> {
    this.BusyId = item.ID;
    this.ErrorMessage = '';
    this.cdr.markForCheck();

    let createdPrincipal: MJCommunicationPrincipalEntity | undefined;
    const previousPrincipalID = item.CommunicationPrincipalID;
    try {
      const p = this.ProviderToUse;
      let principal = (this._metadata?.Principals ?? []).find((pr) =>
        UUIDsEqual(pr.EntityID, item.EntityID),
      );
      if (!principal) {
        const created = await p.GetEntityObject<MJCommunicationPrincipalEntity>(
          'MJ: Communication Principals',
          p.CurrentUser,
        );
        created.EntityID = item.EntityID;
        created.Name = item.Entity ?? item.EntityID;
        created.DisplayOrder = (this._metadata?.Principals.length ?? 0) + 1;
        created.Status = 'Active';
        if (!(await created.Save())) {
          throw new Error(created.LatestResult?.CompleteMessage || 'Failed to create principal.');
        }
        principal = created;
        createdPrincipal = created;
      }

      item.CommunicationPrincipalID = principal.ID;
      if (!(await item.Save())) {
        item.CommunicationPrincipalID = previousPrincipalID;
        const linkError = item.LatestResult?.CompleteMessage || 'Failed to link principal.';
        if (createdPrincipal && !(await createdPrincipal.Delete())) {
          throw new Error(
            `${linkError} The new principal "${createdPrincipal.Name}" could not be removed ` +
              `(${createdPrincipal.LatestResult?.CompleteMessage ?? 'unknown error'}); delete it by hand.`,
          );
        }
        throw new Error(linkError);
      }
      this.RefreshRequested.emit();
    } catch (err) {
      item.CommunicationPrincipalID = previousPrincipalID;
      this.ErrorMessage = err instanceof Error ? err.message : 'Failed to register principal.';
    } finally {
      this.BusyId = null;
      this.cdr.markForCheck();
    }
  }
}
