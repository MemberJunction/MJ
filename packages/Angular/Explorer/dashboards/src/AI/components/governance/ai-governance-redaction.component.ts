import { Component, OnInit, AfterViewInit, OnDestroy, ChangeDetectionStrategy, ChangeDetectorRef, inject } from '@angular/core';
import { CompositeKey, RunView } from '@memberjunction/core';
import { MJRedactionModeEntity, ResourceData } from '@memberjunction/core-entities';
import { BaseResourceComponent } from '@memberjunction/ng-shared';
import { RegisterClass } from '@memberjunction/global';
import { BuildGovernanceAgentContext } from '../../governance/ai-governance-core';

/**
 * Govern → Redaction Modes.
 *
 * First-class management view for `MJ: Redaction Modes` (`PIIEgressInterceptor` drivers)
 * promoted out of Knowledge Hub into AI Governance.
 *
 * 🚨 SAFETY BOUNDARY: Exposes read-only context only to the AI agent; redaction driver
 * edits occur through the full entity form.
 */
@RegisterClass(BaseResourceComponent, 'AIGovernanceRedactionResource')
@Component({
    standalone: false,
    selector: 'mj-ai-governance-redaction',
    templateUrl: './ai-governance-redaction.component.html',
    styleUrls: ['./ai-governance-shared.css'],
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AIGovernanceRedactionComponent extends BaseResourceComponent implements OnInit, AfterViewInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);

    public IsLoading = false;
    public LoadError: string | null = null;
    public SearchTerm = '';
    public ReversibilityFilter: 'all' | 'reversible' | 'irreversible' = 'all';
    public StatusFilter: 'all' | 'Active' | 'Disabled' = 'all';

    public Modes: MJRedactionModeEntity[] = [];
    public SelectedMode: MJRedactionModeEntity | null = null;
    public DetailVisible = false;

    public override async GetResourceDisplayName(_data: ResourceData): Promise<string> {
        return 'Redaction Modes';
    }

    public override async GetResourceIconClass(_data: ResourceData): Promise<string> {
        return 'fa-solid fa-eye-slash';
    }

    public override async ngOnInit(): Promise<void> {
        super.ngOnInit();
        await this.LoadData();
        this.NotifyLoadComplete();
    }

    public ngAfterViewInit(): void {
        this.publishAgentContext();
    }

    public override ngOnDestroy(): void {
        super.ngOnDestroy();
    }

    public get FilteredModes(): MJRedactionModeEntity[] {
        const q = this.SearchTerm.trim().toLowerCase();
        return this.Modes.filter((m) => {
            if (q && !(m.Name.toLowerCase().includes(q) || m.DriverClass.toLowerCase().includes(q) || (m.Description ?? '').toLowerCase().includes(q))) {
                return false;
            }
            if (this.StatusFilter !== 'all' && m.Status !== this.StatusFilter) {
                return false;
            }
            if (this.ReversibilityFilter === 'reversible' && !m.IsReversible) {
                return false;
            }
            if (this.ReversibilityFilter === 'irreversible' && m.IsReversible) {
                return false;
            }
            return true;
        });
    }

    public async LoadData(): Promise<void> {
        this.IsLoading = true;
        this.LoadError = null;
        this.cdr.markForCheck();
        try {
            const rv = RunView.FromMetadataProvider(this.ProviderToUse);
            const res = await rv.RunView<MJRedactionModeEntity>({
                EntityName: 'MJ: Redaction Modes',
                OrderBy: 'DisplayOrder ASC, Name ASC',
                ResultType: 'entity_object',
            });
            if (!res.Success) {
                this.LoadError = res.ErrorMessage || 'Failed to load MJ: Redaction Modes.';
                this.Modes = [];
            } else {
                this.Modes = res.Results ?? [];
            }
            this.publishAgentContext();
        } catch (err) {
            this.LoadError = err instanceof Error ? err.message : 'Failed to load redaction modes.';
        } finally {
            this.IsLoading = false;
            this.cdr.markForCheck();
        }
    }

    public InspectMode(mode: MJRedactionModeEntity): void {
        this.SelectedMode = mode;
        this.DetailVisible = true;
        this.cdr.markForCheck();
    }

    public CloseDetail(): void {
        this.DetailVisible = false;
        this.cdr.markForCheck();
    }

    public FormatConfigJSON(raw: string | null): string {
        if (!raw || raw.trim().length === 0) return '{}';
        try {
            return JSON.stringify(JSON.parse(raw), null, 2);
        } catch {
            return raw;
        }
    }

    public OpenModeRecord(modeId: string): void {
        this.navigationService.OpenEntityRecord('MJ: Redaction Modes', CompositeKey.FromID(modeId));
    }

    public CreateNewMode(): void {
        this.navigationService.OpenNewEntityRecord('MJ: Redaction Modes');
    }

    public RepublishAgentContext(): void {
        this.publishAgentContext();
    }

    private publishAgentContext(): void {
        if (!this.navigationService) return;
        this.navigationService.SetAgentContext(
            this,
            BuildGovernanceAgentContext({
                Surface: 'AI Governance — Redaction Modes',
                ActiveSection: 'redaction',
                ItemCount: this.Modes.length,
                FilteredCount: this.FilteredModes.length,
                VisibleNames: this.FilteredModes.map((m) => m.Name),
            }),
        );
        this.navigationService.SetAgentClientTools(this, []);
    }
}

export function LoadAIGovernanceRedaction(): void {
    // Tree-shaking prevention
}
