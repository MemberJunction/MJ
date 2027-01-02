import { Component, OnInit, AfterViewInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import { ResourceData } from '@memberjunction/core-entities';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { RegisterClass, UUIDSet } from '@memberjunction/global';
import {
    BuildGovernanceAgentContext,
    ComplianceAuditRow,
    MapPromptRunsToAuditRows,
    MS_PER_UTC_DAY,
    PromptRunAuditProjection,
} from '../../governance/ai-governance-core';

type AuditOutcomeFilter = 'All' | 'Allowed' | 'Refused' | 'Stale Warning';
type AuditRangeKey = '24h' | '7d' | '30d' | 'all';

/**
 * Govern → Compliance Audit Log.
 *
 * Inspects governed `MJ: AI Prompt Runs` rows (`PrivacyRequirementID IS NOT NULL`), showing
 * `VendorAgreementTermID`, `DeveloperAgreementTermID`, `CustomExemptionApplied`, and the
 * complete `PrivacyEvaluationJSON` audit snapshot for SOC2 / HIPAA / ISO verification.
 *
 * 🚨 SAFETY BOUNDARY: Strictly read-only audit surface; never mutates prompt run records.
 */
@RegisterClass(BaseResourceComponent, 'AIGovernanceAuditResource')
@Component({
    standalone: false,
    selector: 'mj-ai-governance-audit',
    templateUrl: './ai-governance-audit.component.html',
    styleUrls: ['./ai-governance-shared.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIGovernanceAuditComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
    /** Default page cap for recent compliance audit rows returned in one query. */
    private static readonly MAX_AUDIT_ROWS = 200; // UI audit table window; full history remains queryable in SQL/Data Explorer

    private readonly cdr = inject(ChangeDetectorRef);
    private loadSequence = 0;

    public IsLoading = false;
    public IsLoadingMore = false;
    public LoadError: string | null = null;
    public SearchTerm = '';
    public OutcomeFilter: AuditOutcomeFilter = 'All';
    public TimeRange: AuditRangeKey = '7d';

    public AuditRows: ComplianceAuditRow[] = [];
    public TotalAuditCount = 0;
    public SelectedRow: ComplianceAuditRow | null = null;
    public DrawerVisible = false;

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Compliance Audit';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-clipboard-check';
    }

    public override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        this.applyQueryParams(this.GetQueryParams());
        await this.LoadData();
        this.NotifyLoadComplete();
    }

    public ngAfterViewInit(): void {
        this.publishAgentContext();
    }

    public override ngOnDestroy(): void {
        super.ngOnDestroy();
    }

    protected override OnQueryParamsChanged(params: Record<string, string>, _source: 'popstate' | 'deeplink'): void {
        this.applyQueryParams(params);
        this.cdr.markForCheck();
    }

    public get Engine(): AIEngineBase {
        return (AIEngineBase.GetProviderInstance<AIEngineBase>(this.ProviderToUse, AIEngineBase) as AIEngineBase | undefined) ?? AIEngineBase.Instance;
    }

    public get FilteredRows(): ComplianceAuditRow[] {
        const q = this.SearchTerm.trim().toLowerCase();
        return this.AuditRows.filter((row) => {
            if (this.OutcomeFilter !== 'All' && row.Outcome !== this.OutcomeFilter) {
                return false;
            }
            if (!q) return true;
            return (
                row.PromptName.toLowerCase().includes(q) ||
                row.ModelName.toLowerCase().includes(q) ||
                row.VendorName.toLowerCase().includes(q) ||
                row.RequirementName.toLowerCase().includes(q) ||
                row.SummaryNote.toLowerCase().includes(q)
            );
        });
    }

    public get RefusedCount(): number {
        return this.AuditRows.filter((r) => r.Outcome === 'Refused').length;
    }

    public get StaleWarningCount(): number {
        return this.AuditRows.filter((r) => r.Outcome === 'Stale Warning').length;
    }

    public get HasMoreRows(): boolean {
        return this.TotalAuditCount > this.AuditRows.length;
    }

    public async LoadData(append: boolean = false): Promise<void> {
        const seq = ++this.loadSequence;
        if (append) {
            this.IsLoadingMore = true;
        } else {
            this.IsLoading = true;
        }
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            await this.Engine.Config(false, this.ProviderToUse.CurrentUser, this.ProviderToUse);
            if (seq !== this.loadSequence) return;
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const extraFilter = this.buildExtraFilter();
            const startRow = append ? this.AuditRows.length : 0;
            const res = await rv.RunView<PromptRunAuditProjection>({
                EntityName: 'MJ: AI Prompt Runs',
                Fields: [
                    'ID',
                    'RunAt',
                    'Model',
                    'Vendor',
                    'Prompt',
                    'PrivacyRequirementID',
                    'VendorAgreementTermID',
                    'DeveloperAgreementTermID',
                    'PrivacyEvaluationJSON',
                    'Success',
                    'ErrorMessage',
                ],
                ExtraFilter: extraFilter,
                OrderBy: 'RunAt DESC, ID DESC',
                StartRow: startRow,
                MaxRows: AIGovernanceAuditComponent.MAX_AUDIT_ROWS,
                ResultType: 'simple',
            });
            if (seq !== this.loadSequence) return;
            if (!res.Success) {
                this.LoadError = res.ErrorMessage || 'Failed to query MJ: AI Prompt Runs audit records.';
                if (!append) {
                    this.AuditRows = [];
                    this.TotalAuditCount = 0;
                }
            } else {
                const mapped = MapPromptRunsToAuditRows(res.Results ?? [], this.Engine.PrivacyRequirementsByID);
                if (append) {
                    const existingIds = new UUIDSet(this.AuditRows.map((r) => r.RunID));
                    const fresh = mapped.filter((r) => !existingIds.Has(r.RunID));
                    this.AuditRows = [...this.AuditRows, ...fresh];
                } else {
                    this.AuditRows = mapped;
                }
                this.TotalAuditCount = Math.max(this.AuditRows.length, res.TotalRowCount ?? this.AuditRows.length);
            }
            this.publishAgentContext();
        } catch (err) {
            if (seq !== this.loadSequence) return;
            this.LoadError = err instanceof Error ? err.message : 'Failed to load compliance audit log.';
        } finally {
            if (seq === this.loadSequence) {
                this.IsLoading = false;
                this.IsLoadingMore = false;
                this.cdr.markForCheck();
            }
        }
    }

    public LoadMoreRows(): void {
        if (this.IsLoadingMore || !this.HasMoreRows) return;
        void this.LoadData(true);
    }

    public RepublishAgentContext(): void {
        this.publishAgentContext();
    }

    public SetTimeRange(range: AuditRangeKey): void {
        if (this.TimeRange === range) return;
        this.TimeRange = range;
        this.UpdateQueryParams({ range });
        void this.LoadData();
    }

    public SetOutcomeFilter(outcome: AuditOutcomeFilter): void {
        this.OutcomeFilter = outcome;
        this.UpdateQueryParams({ outcome: outcome === 'All' ? null : outcome });
        this.publishAgentContext();
        this.cdr.markForCheck();
    }

    public InspectRow(row: ComplianceAuditRow): void {
        this.SelectedRow = row;
        this.DrawerVisible = true;
        this.cdr.markForCheck();
    }

    public CloseDrawer(): void {
        this.DrawerVisible = false;
        this.cdr.markForCheck();
    }

    public FormatSnapshotJSON(row: ComplianceAuditRow): string {
        if (row.Snapshot) {
            return JSON.stringify(row.Snapshot, null, 2);
        }
        if (row.RawJSON) {
            try {
                return JSON.stringify(JSON.parse(row.RawJSON), null, 2);
            } catch {
                return row.RawJSON;
            }
        }
        return '{}';
    }

    public async CopySnapshotJSON(row: ComplianceAuditRow): Promise<void> {
        const text = this.FormatSnapshotJSON(row);
        try {
            if (typeof navigator !== 'undefined' && navigator.clipboard) {
                await navigator.clipboard.writeText(text);
                MJNotificationService.Instance?.CreateSimpleNotification(
                    'Copied PrivacyEvaluationJSON to clipboard.',
                    'success',
                    2500,
                );
            }
        } catch {
            MJNotificationService.Instance?.CreateSimpleNotification('Unable to access clipboard.', 'warning', 2500);
        }
    }

    public OpenPromptRunRecord(runId: string): void {
        this.navigationService.OpenEntityRecord('MJ: AI Prompt Runs', CompositeKey.FromID(runId));
    }

    private buildExtraFilter(): string {
        const clauses: string[] = ['PrivacyRequirementID IS NOT NULL'];
        const daysByRange: Record<AuditRangeKey, number | null> = {
            '24h': 1,
            '7d': 7,
            '30d': 30,
            all: null,
        };
        const days = daysByRange[this.TimeRange];
        if (days !== null) {
            const cutoff = new Date(Date.now() - days * MS_PER_UTC_DAY).toISOString();
            clauses.push(`RunAt >= '${cutoff}'`);
        }
        return clauses.join(' AND ');
    }

    private applyQueryParams(params: Record<string, string>): void {
        const outcome = params['outcome'];
        if (outcome === 'Allowed' || outcome === 'Refused' || outcome === 'Stale Warning') {
            this.OutcomeFilter = outcome;
        }
        const range = params['range'];
        if (range === '24h' || range === '7d' || range === '30d' || range === 'all') {
            this.TimeRange = range;
        }
    }

    private publishAgentContext(): void {
        if (!this.navigationService) return;
        this.navigationService.SetAgentContext(
            this,
            BuildGovernanceAgentContext({
                Surface: 'AI Governance — Compliance Audit Log',
                ActiveSection: 'audit',
                ItemCount: this.AuditRows.length,
                FilteredCount: this.FilteredRows.length,
                AlertCount: this.RefusedCount + this.StaleWarningCount,
                Extras: {
                    OutcomeFilter: this.OutcomeFilter,
                    TimeRange: this.TimeRange,
                    RefusedCount: this.RefusedCount,
                    StaleWarningCount: this.StaleWarningCount,
                },
            }),
        );
        this.navigationService.SetAgentClientTools(this, []);
    }
}

export function LoadAIGovernanceAudit(): void {
    // Tree-shaking prevention
}
