import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, inject } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { CompositeKey, RunView, type EntityInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective } from '@memberjunction/ng-ui-components';
import { CommunicationsSimulateComplianceGateOperation } from '@memberjunction/core-entities';
import type { ComplianceGateResult, MessageClass } from '@memberjunction/communication-types';
import { RequireCommsOpOutput, type CommsAdminLoadedMetadata } from './communications-admin.types';

export interface PrincipalRecordSearchMatch {
  RecordId: string;
  DisplayName: string;
}

@Component({
  selector: 'mj-comms-gate-simulator-tab',
  standalone: true,
  imports: [FormsModule, MJAlertComponent, MJButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrls: ['./communications-admin.css'],
  template: `
    <div class="comms-card">
      <div class="comms-card-header">
        <div>
          <h3 class="comms-card-title">Compliance Gate Simulator</h3>
          <p class="comms-card-subtitle">
            Evaluate Suppressions, Regimes, Preferences, and EnforcementMode before sending.
          </p>
        </div>
        <button type="button" mjButton variant="primary" size="sm" [disabled]="IsSimulating || !SelectedSenderId" (click)="RunSimulation()">
          <i class="fa-solid fa-play"></i>
          {{ IsSimulating ? 'Evaluating…' : 'Simulate Gate' }}
        </button>
      </div>

      @if (Metadata) {
        <div class="comms-grid-2">
          <div class="comms-field">
            <label for="sim-sender">Sender</label>
            <select id="sim-sender" class="mj-input" [(ngModel)]="SelectedSenderId">
              @for (s of Metadata.Senders; track s.ID) {
                <option [value]="s.ID">{{ s.Name }} ({{ s.EnforcementMode ?? 'Inherit' }})</option>
              }
            </select>
          </div>

          <div class="comms-field">
            <label for="sim-principal">Principal Type</label>
            <select
              id="sim-principal"
              class="mj-input"
              [(ngModel)]="SelectedPrincipalId"
              (ngModelChange)="OnPrincipalChanged()"
            >
              <option value="">(None)</option>
              @for (p of Metadata.Principals; track p.ID) {
                <option [value]="p.ID">{{ p.Name }} ({{ p.Entity }})</option>
              }
            </select>
          </div>

          <div class="comms-field">
            <label for="sim-record-id">Principal Record ID (optional)</label>
            <input id="sim-record-id" class="mj-input" type="text" [(ngModel)]="RecordId" placeholder="UUID or compact key of principal record" />
            @if (SelectedPrincipalEntityInfo) {
              <div class="comms-record-search-box">
                <div class="comms-actions-row">
                  <input
                    class="mj-input"
                    style="flex: 1;"
                    type="text"
                    [(ngModel)]="RecordSearchText"
                    [placeholder]="'Search ' + SelectedPrincipalEntityInfo.Name + ' records…'"
                    [attr.aria-label]="'Search ' + SelectedPrincipalEntityInfo.Name + ' records'"
                    (keyup.enter)="SearchPrincipalRecords()"
                  />
                  <button type="button"
                    mjButton
                    variant="outline"
                    size="sm"
                    [disabled]="IsSearchingRecords"
                    (click)="SearchPrincipalRecords()"
                  >
                    <i class="fa-solid fa-magnifying-glass"></i>
                    {{ IsSearchingRecords ? 'Searching…' : 'Search' }}
                  </button>
                </div>
                @if (RecordSearchError) {
                  <mj-alert class="comms-alert" Variant="error" Size="sm" [Message]="RecordSearchError" />
                }
                @if (RecordSearchResults.length > 0) {
                  <div class="comms-record-results">
                    @for (match of RecordSearchResults; track match.RecordId) {
                      <button
                        type="button"
                        class="comms-record-option"
                        (click)="SelectPrincipalRecord(match.RecordId)"
                      >
                        <span>{{ match.DisplayName }}</span>
                        <span class="comms-cell-mono">{{ match.RecordId }}</span>
                      </button>
                    }
                  </div>
                }
              </div>
            }
          </div>

          <div class="comms-field">
            <label for="sim-pref">Preference (required for Marketing)</label>
            <select id="sim-pref" class="mj-input" [(ngModel)]="SelectedPreferenceId">
              <option value="">(No preference)</option>
              @for (pref of Metadata.Preferences; track pref.ID) {
                <option [value]="pref.ID">{{ pref.Name }} [{{ pref.MessageClass }}]</option>
              }
            </select>
          </div>

          <div class="comms-field">
            <label for="sim-class">Message Class</label>
            <select id="sim-class" class="mj-input" [(ngModel)]="MessageClass">
              <option value="Marketing">Marketing</option>
              <option value="Operational">Operational</option>
              <option value="Transactional">Transactional</option>
            </select>
          </div>

          <div class="comms-field">
            <label for="sim-jurisdiction">Recipient Jurisdiction (optional)</label>
            <select id="sim-jurisdiction" class="mj-input" [(ngModel)]="RecipientJurisdictionId">
              <option value="">(Unknown)</option>
              @for (j of Metadata.Jurisdictions; track j.ID) {
                <option [value]="j.ID">{{ j.Name }}</option>
              }
            </select>
          </div>
        </div>
      }
    </div>

    @if (ErrorMessage) {
      <mj-alert Variant="error" Size="sm" [Message]="ErrorMessage" />
    }

    @if (DecisionResult) {
      <div class="comms-card">
        <div class="comms-card-header">
          <div>
            <h3 class="comms-card-title">Compliance Decision</h3>
            @if (DecisionResult.Detail) {
              <p class="comms-card-subtitle">{{ DecisionResult.Detail }}</p>
            }
          </div>
          <span
            class="comms-pill"
            [class.comms-pill--allowed]="DecisionResult.Decision === 'Allowed'"
            [class.comms-pill--blocked]="DecisionResult.Decision === 'Blocked'"
            [class.comms-pill--deferred]="DecisionResult.Decision === 'Deferred'"
          >
            {{ DecisionResult.Decision }}
          </span>
        </div>
        <pre class="comms-json">{{ DecisionJson }}</pre>
      </div>
    }
  `,
})
export class CommsGateSimulatorTabComponent extends BaseAngularComponent {
  /** Maximum candidate records returned by the inline principal record picker. */
  private static readonly MAX_RECORD_SEARCH_ROWS = 10;

  private readonly cdr = inject(ChangeDetectorRef);
  private _metadata: CommsAdminLoadedMetadata | null = null;

  @Input()
  public set Metadata(value: CommsAdminLoadedMetadata | null) {
    this._metadata = value;
    if (value && !this.SelectedSenderId && value.Senders.length > 0) {
      this.SelectedSenderId = value.Senders[0].ID;
    }
  }
  public get Metadata(): CommsAdminLoadedMetadata | null {
    return this._metadata;
  }

  /** Optional jurisdiction pre-selected when jumping from the Jurisdictions inspector. */
  @Input()
  public set InitialRecipientJurisdictionId(value: string | null) {
    if (value) {
      this.RecipientJurisdictionId = value;
      this.cdr.markForCheck();
    }
  }

  public SelectedSenderId = '';
  public SelectedPrincipalId = '';
  public RecordId = '';
  public RecordSearchText = '';
  public IsSearchingRecords = false;
  public RecordSearchError = '';
  public RecordSearchResults: PrincipalRecordSearchMatch[] = [];
  public SelectedPreferenceId = '';
  public MessageClass: MessageClass = 'Marketing';
  public RecipientJurisdictionId = '';
  public IsSimulating = false;
  public ErrorMessage = '';
  public DecisionResult: ComplianceGateResult | null = null;
  public DecisionJson = '';

  public get SelectedPrincipalEntityInfo(): EntityInfo | null {
    if (!this.SelectedPrincipalId || !this._metadata) return null;
    const principal = this._metadata.Principals.find((p) => UUIDsEqual(p.ID, this.SelectedPrincipalId));
    if (!principal) return null;
    const entities = this.ProviderToUse?.Entities ?? [];
    return entities.find((e) => UUIDsEqual(e.ID, principal.EntityID)) ?? null;
  }

  public OnPrincipalChanged(): void {
    this.RecordSearchText = '';
    this.RecordSearchError = '';
    this.RecordSearchResults = [];
    this.cdr.markForCheck();
  }

  public async SearchPrincipalRecords(): Promise<void> {
    const entityInfo = this.SelectedPrincipalEntityInfo;
    if (!entityInfo) return;

    this.IsSearchingRecords = true;
    this.RecordSearchError = '';
    this.RecordSearchResults = [];
    this.cdr.markForCheck();

    try {
      const fields = Array.from(
        new Set([
          ...entityInfo.PrimaryKeys.map((pk) => pk.Name),
          ...(entityInfo.NameField ? [entityInfo.NameField.Name] : []),
        ]),
      );
      const rv = RunView.FromMetadataProvider(this.ProviderToUse);
      const res = await rv.RunView<Record<string, string | number | boolean | Date | null>>({
        EntityName: entityInfo.Name,
        UserSearchString: this.RecordSearchText.trim() || undefined,
        Fields: fields.length > 0 ? fields : undefined,
        MaxRows: CommsGateSimulatorTabComponent.MAX_RECORD_SEARCH_ROWS,
        ResultType: 'simple',
      });
      if (!res.Success) {
        throw new Error(res.ErrorMessage || `Failed to search ${entityInfo.Name} records.`);
      }
      this.RecordSearchResults = res.Results.map((row) => this.toSearchMatch(entityInfo, row));
    } catch (err) {
      this.RecordSearchError = err instanceof Error ? err.message : 'Record search failed.';
    } finally {
      this.IsSearchingRecords = false;
      this.cdr.markForCheck();
    }
  }

  public SelectPrincipalRecord(recordId: string): void {
    this.RecordId = recordId;
    this.RecordSearchResults = [];
    this.RecordSearchError = '';
    this.cdr.markForCheck();
  }

  private toSearchMatch(
    entityInfo: EntityInfo,
    row: Record<string, string | number | boolean | Date | null>,
  ): PrincipalRecordSearchMatch {
    const key = CompositeKey.FromEntityRecord(entityInfo, row);
    const compactId = key.ToCompactURLSegment();
    const nameField = entityInfo.NameField?.Name;
    const rawName = nameField ? row[nameField] : null;
    const displayName = rawName !== null && rawName !== undefined && String(rawName).trim()
      ? String(rawName)
      : compactId;
    return { RecordId: compactId, DisplayName: displayName };
  }

  public async RunSimulation(): Promise<void> {
    if (!this._metadata || !this.SelectedSenderId) return;

    this.IsSimulating = true;
    this.ErrorMessage = '';
    this.cdr.markForCheck();

    try {
      const payload = RequireCommsOpOutput(
        await new CommunicationsSimulateComplianceGateOperation().Execute(
          {
            SenderID: this.SelectedSenderId,
            PrincipalID: this.SelectedPrincipalId || undefined,
            RecordID: this.RecordId.trim() || undefined,
            PreferenceID: this.SelectedPreferenceId || undefined,
            MessageClass: this.MessageClass,
            RecipientJurisdictionID: this.RecipientJurisdictionId || undefined,
          },
          { provider: this.ProviderToUse },
        ),
        'Server gate simulation failed.',
      );
      if (!payload.Success || !payload.ResultJSON) {
        throw new Error(payload.ErrorMessage || 'Server gate simulation failed.');
      }
      this.DecisionResult = JSON.parse(payload.ResultJSON) as ComplianceGateResult;
      this.DecisionJson = payload.ResultJSON;
    } catch (err) {
      this.ErrorMessage = err instanceof Error ? err.message : 'Simulation failed.';
    } finally {
      this.IsSimulating = false;
      this.cdr.markForCheck();
    }
  }
}
