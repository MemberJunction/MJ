import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { ChangeDetectionStrategy, ChangeDetectorRef, Component, Input, OnChanges, SimpleChanges, inject } from '@angular/core';
import { ConnectorSettingDefResult, IntegrationSyncConfigInput } from '@memberjunction/graphql-dataprovider';
import { IntegrationDataService } from '../../services/integration-data.service';
import { ExtractErrorMessage, IntegrationFeedbackService } from '../../services/integration-feedback.service';

type SettingsTier = 'basic' | 'advanced' | 'expert';

/**
 * Detail sub-tab exposing typed Sync & Discovery tuning overrides (IntegrationGetSyncConfig
 * / IntegrationSetSyncConfig) alongside connector-declared SettingsSchema metadata.
 */
@Component({
  standalone: true,
  selector: 'mj-integration-connection-settings-tab',
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="set-grid">
      <section class="set-card">
        <header class="set-card__head">
          <div>
            <h3 class="set-card__title">
              <i class="fa-solid fa-sliders" aria-hidden="true"></i>
              Sync &amp; Discovery Tuning
            </h3>
            <div class="set-card__sub">Typed per-connection overrides persisted to <code>CompanyIntegration.Configuration</code></div>
          </div>
          <div class="set-tiers" role="group" aria-label="Settings tier">
            @for (tier of Tiers; track tier) {
              <button
                type="button"
                class="set-tier-btn"
                [class.active]="ActiveTier === tier"
                (click)="ActiveTier = tier">
                {{ tier | titlecase }}
              </button>
            }
          </div>
        </header>

        <div class="set-card__body">
          @if (LoadError) {
            <div class="set-error" role="alert">{{ LoadError }}</div>
          } @else if (IsLoading) {
            <div class="set-muted">Loading sync configuration...</div>
          } @else {
            @if (ActiveTier === 'basic') {
              <div class="set-row-2">
                <div class="set-field">
                  <label class="set-label">Sync Concurrency (1–16)</label>
                  <input class="set-input" type="number" min="1" max="16" [(ngModel)]="Config.SyncConcurrency" placeholder="Default (1)" />
                  <span class="set-hint">Entity maps processed concurrently within a dependency layer.</span>
                </div>
                <div class="set-field">
                  <label class="set-label">Fetch Timeout (ms)</label>
                  <input class="set-input" type="number" min="1000" step="1000" [(ngModel)]="Config.FetchTimeoutMs" placeholder="Default (30000)" />
                  <span class="set-hint">Per-page FetchChanges HTTP timeout in milliseconds.</span>
                </div>
              </div>
              <label class="set-check">
                <input type="checkbox" [(ngModel)]="Config.CrossLayerPipeline" />
                <span>Enable cross-layer pipelining (start child maps as soon as their parents complete)</span>
              </label>
            } @else if (ActiveTier === 'advanced') {
              <div class="set-row-2">
                <div class="set-field">
                  <label class="set-label">Max Concurrency (AIMD Cap)</label>
                  <input class="set-input" type="number" min="1" max="32" [(ngModel)]="Config.MaxConcurrency" placeholder="Connector hint" />
                </div>
                <div class="set-field">
                  <label class="set-label">Rate Limit (tokens/sec)</label>
                  <input class="set-input" type="number" min="0.1" step="0.5" [(ngModel)]="Config.RateLimitTokensPerSec" placeholder="Connector default" />
                </div>
              </div>
              <div class="set-row-2">
                <div class="set-field">
                  <label class="set-label">Rate Limit Burst</label>
                  <input class="set-input" type="number" min="1" [(ngModel)]="Config.RateLimitBurst" placeholder="Connector default" />
                </div>
                <div class="set-field set-check-align">
                  <label class="set-check">
                    <input type="checkbox" [(ngModel)]="Config.PartitionReconcile" />
                    <span>Enable Merkle Partition Reconcile</span>
                  </label>
                </div>
              </div>
            } @else {
              <div class="set-row-2">
                <div class="set-field">
                  <label class="set-label">Discovery Time Budget (ms)</label>
                  <input class="set-input" type="number" min="5000" step="5000" [(ngModel)]="Config.DiscoveryTimeBudgetMs" placeholder="Default" />
                </div>
                <div class="set-field">
                  <label class="set-label">Discovery Batch Size</label>
                  <input class="set-input" type="number" min="10" [(ngModel)]="Config.DiscoveryBatchSize" placeholder="Default (500)" />
                </div>
              </div>
              <div class="set-row-2">
                <div class="set-field">
                  <label class="set-label">Discovery Max Sample Records</label>
                  <input class="set-input" type="number" min="10" [(ngModel)]="Config.DiscoveryMaxRecords" placeholder="Default (500)" />
                </div>
                <div class="set-field set-check-align">
                  <label class="set-check">
                    <input type="checkbox" [(ngModel)]="Config.DeactivateAbsent" />
                    <span>Deactivate absent objects during discovery</span>
                  </label>
                </div>
              </div>
            }

            <div class="set-footer">
              <button type="button" class="set-btn" [disabled]="IsSaving" (click)="Load()">Reset</button>
              <button type="button" class="set-btn set-btn--primary" [disabled]="IsSaving" (click)="Save()">
                <i class="fa-solid" [class]="IsSaving ? 'fa-spinner fa-spin' : 'fa-check'" aria-hidden="true"></i>
                {{ IsSaving ? 'Saving...' : 'Save Tuning Settings' }}
              </button>
            </div>
          }
        </div>
      </section>

      @if (SchemaSettings.length > 0) {
        <section class="set-card">
          <header class="set-card__head">
            <div>
              <h3 class="set-card__title">
                <i class="fa-solid fa-book-open" aria-hidden="true"></i>
                Connector Settings Reference ({{ SchemaSettings.length }})
              </h3>
              <div class="set-card__sub">Declared by connector <code>SettingsSchema</code></div>
            </div>
          </header>
          <div class="set-card__body">
            <div class="set-schema-list">
              @for (s of FilteredSchemaSettings; track s.Key) {
                <div class="set-schema-row">
                  <div>
                    <strong>{{ s.Label }}</strong>
                    <code class="set-key">{{ s.Key }}</code>
                    <div class="set-hint">{{ s.Description }}</div>
                  </div>
                  <div class="set-schema-meta">
                    <span class="set-pill">{{ s.Tier }}</span>
                    <span class="set-pill">{{ s.Type }}</span>
                  </div>
                </div>
              }
            </div>
          </div>
        </section>
      }
    </div>
  `,
  styles: [`
    :host { display: block; width: 100%; }
    .set-grid { display: flex; flex-direction: column; gap: 16px; }
    .set-card {
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: var(--mj-radius-lg, 12px);
      overflow: hidden;
    }
    .set-card__head {
      padding: 14px 16px;
      border-bottom: 1px solid var(--mj-border-subtle, var(--mj-border-default));
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      flex-wrap: wrap;
    }
    .set-card__title { margin: 0; font-size: 14px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
    .set-card__title i { color: var(--mj-brand-primary); }
    .set-card__sub { font-size: 12px; color: var(--mj-text-muted); margin-top: 2px; }
    .set-tiers {
      display: inline-flex;
      background: var(--mj-bg-surface-sunken);
      border: 1px solid var(--mj-border-default);
      border-radius: 7px;
      padding: 2px;
      gap: 2px;
    }
    .set-tier-btn {
      border: none;
      background: transparent;
      color: var(--mj-text-secondary);
      padding: 4px 10px;
      border-radius: 5px;
      font-size: 12px;
      cursor: pointer;
    }
    .set-tier-btn.active {
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-weight: 600;
      box-shadow: var(--mj-shadow-sm);
    }
    .set-card__body { padding: 16px; display: flex; flex-direction: column; gap: 14px; }
    .set-row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; }
    .set-field { display: flex; flex-direction: column; gap: 5px; }
    .set-label { font-size: 12px; font-weight: 600; color: var(--mj-text-secondary); }
    .set-input {
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      border-radius: 6px;
      padding: 7px 10px;
      font-size: 13px;
      color: var(--mj-text-primary);
    }
    .set-hint { font-size: 11.5px; color: var(--mj-text-muted); }
    .set-check { display: flex; align-items: center; gap: 8px; font-size: 13px; cursor: pointer; }
    .set-check-align { justify-content: flex-end; padding-bottom: 6px; }
    .set-footer { display: flex; justify-content: flex-end; gap: 8px; padding-top: 8px; border-top: 1px solid var(--mj-border-subtle, var(--mj-border-default)); }
    .set-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 7px 14px;
      border-radius: 7px;
      border: 1px solid var(--mj-border-default);
      background: var(--mj-bg-surface);
      color: var(--mj-text-primary);
      font-size: 12.5px;
      cursor: pointer;
    }
    .set-btn--primary {
      background: var(--mj-brand-primary);
      border-color: var(--mj-brand-primary);
      color: var(--mj-brand-on-primary, #fff);
      font-weight: 600;
    }
    .set-schema-list { display: flex; flex-direction: column; gap: 8px; }
    .set-schema-row {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
      padding: 9px 11px;
      border-radius: 7px;
      background: var(--mj-bg-surface-card);
      border: 1px solid var(--mj-border-subtle, var(--mj-border-default));
      font-size: 12.5px;
    }
    .set-key { margin-left: 6px; font-size: 11px; color: var(--mj-text-muted); }
    .set-schema-meta { display: flex; gap: 5px; flex-shrink: 0; }
    .set-pill {
      font-size: 10.5px;
      padding: 2px 7px;
      border-radius: 999px;
      background: var(--mj-bg-surface);
      border: 1px solid var(--mj-border-default);
      color: var(--mj-text-secondary);
    }
    .set-error { padding: 10px 12px; border-radius: 7px; background: var(--mj-status-error-bg); color: var(--mj-status-error-text); font-size: 12.5px; }
    .set-muted { color: var(--mj-text-muted); font-size: 13px; }
    @media (max-width: 720px) { .set-row-2 { grid-template-columns: 1fr; } }
  `]
})
export class ConnectionSettingsTabComponent implements OnChanges {
  @Input() CompanyIntegrationID = '';

  public readonly Tiers: ReadonlyArray<SettingsTier> = ['basic', 'advanced', 'expert'];
  public ActiveTier: SettingsTier = 'basic';
  public Config: IntegrationSyncConfigInput = {};
  public SchemaSettings: ConnectorSettingDefResult[] = [];
  public IsLoading = false;
  public IsSaving = false;
  public LoadError: string | null = null;

  private readonly dataService = inject(IntegrationDataService);
  private readonly feedback = inject(IntegrationFeedbackService);
  private readonly cdr = inject(ChangeDetectorRef);

  public get FilteredSchemaSettings(): ConnectorSettingDefResult[] {
    return this.SchemaSettings.filter(s => s.Tier.toLowerCase() === this.ActiveTier);
  }

  public ngOnChanges(changes: SimpleChanges): void {
    if (changes['CompanyIntegrationID'] && this.CompanyIntegrationID) {
      void this.Load();
    }
  }

  public async Load(): Promise<void> {
    if (!this.CompanyIntegrationID) return;
    this.IsLoading = true;
    this.LoadError = null;
    this.cdr.markForCheck();
    try {
      const [cfgRes, schemaRes] = await Promise.all([
        this.dataService.GetSyncConfig(this.CompanyIntegrationID),
        this.dataService.GetConnectorSettingsSchema(this.CompanyIntegrationID).catch(() => ({ Success: false, Message: '', Settings: [] as ConnectorSettingDefResult[] }))
      ]);
      if (!cfgRes.Success) {
        this.LoadError = cfgRes.Message || 'Failed to load sync configuration.';
      } else {
        this.Config = {
          SyncConcurrency: cfgRes.SyncConcurrency,
          MaxConcurrency: cfgRes.MaxConcurrency,
          RateLimitTokensPerSec: cfgRes.RateLimitTokensPerSec,
          RateLimitBurst: cfgRes.RateLimitBurst,
          CrossLayerPipeline: cfgRes.CrossLayerPipeline,
          PartitionReconcile: cfgRes.PartitionReconcile,
          DiscoveryTimeBudgetMs: cfgRes.DiscoveryTimeBudgetMs,
          FetchTimeoutMs: cfgRes.FetchTimeoutMs,
          DiscoveryBatchSize: cfgRes.DiscoveryBatchSize,
          DiscoveryMaxRecords: cfgRes.DiscoveryMaxRecords,
          DeactivateAbsent: cfgRes.DeactivateAbsent,
        };
      }
      this.SchemaSettings = schemaRes.Success ? schemaRes.Settings : [];
    } catch (err) {
      this.LoadError = ExtractErrorMessage(err, 'Failed to load sync configuration.');
    } finally {
      this.IsLoading = false;
      this.cdr.markForCheck();
    }
  }

  public async Save(): Promise<void> {
    if (!this.CompanyIntegrationID || this.IsSaving) return;
    this.IsSaving = true;
    this.cdr.markForCheck();
    try {
      const cleanConfig: IntegrationSyncConfigInput = {};
      for (const [k, v] of Object.entries(this.Config)) {
        if (v !== null && v !== undefined && v !== '') {
          (cleanConfig as Record<string, unknown>)[k] = v;
        }
      }
      const res = await this.dataService.SetSyncConfig(this.CompanyIntegrationID, cleanConfig);
      if (!res.Success) {
        this.feedback.ShowError('Save Tuning Failed', res.Message || 'Server rejected sync configuration update.');
      } else {
        this.feedback.ShowSuccess('Sync Tuning Saved', 'Updated connection sync and discovery settings.');
      }
    } catch (err) {
      this.feedback.ShowError('Save Tuning Failed', ExtractErrorMessage(err));
    } finally {
      this.IsSaving = false;
      this.cdr.markForCheck();
    }
  }
}
