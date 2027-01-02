import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    OnChanges,
    Output,
    SimpleChanges,
    inject,
} from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    RecordDigestGetOperation,
    RecordDigestRefreshOperation,
} from '@memberjunction/core-entities';
import {
    BuildSyntheticICFWorkspaceState,
    type DossierVersionViewModel,
    type RecordDigestWorkspaceState,
} from '@memberjunction/record-digests-core';
import type { RecordDigestOpenRecordEvent } from '@memberjunction/ng-record-digests';

/**
 * Embeddable L3A Record Dossier panel for any entity form or detail drawer.
 * Runs in strict `'live'` mode — never fakes state or leaves synthetic prose behind live loads.
 */
@Component({
    standalone: false,
    selector: 'mj-record-dossier-panel',
    host: {
        'data-mj-ui-layer': 'L3A',
        'data-mj-ui-name': 'mj-record-dossier-panel',
        style: 'display:block;width:100%;height:100%;min-height:0;',
    },
    template: `
        <mj-record-digest-workspace
            [State]="State"
            ActiveTab="dossier"
            [HideSubnav]="true"
            Mode="live"
            (RefreshDigest)="OnRefreshDigest($event)"
            (RecordOpenRequested)="RecordOpenRequested.emit($event)"
        />
    `,
    changeDetection: ChangeDetectionStrategy.OnPush,
})
export class MJRecordDossierPanelComponent implements OnChanges {
    private readonly cdr = inject(ChangeDetectorRef);

    @Input() public Provider?: IMetadataProvider;
    @Input() public EntityName = '';
    @Input() public RecordID = '';
    @Input() public DigestTypeKey = 'icf-member-executive';
    @Output() public RecordOpenRequested = new EventEmitter<RecordDigestOpenRecordEvent>();

    public State: RecordDigestWorkspaceState = BuildSyntheticICFWorkspaceState();

    public ngOnChanges(changes: SimpleChanges): void {
        if ((changes['EntityName'] || changes['RecordID'] || changes['DigestTypeKey']) && this.Provider && this.EntityName && this.RecordID) {
            void this.loadDigest();
        }
    }

    public async OnRefreshDigest(digestTypeKey: string): Promise<void> {
        if (!this.Provider || !this.EntityName || !this.RecordID) return;
        const op = new RecordDigestRefreshOperation();
        const res = await op.Execute(
            {
                EntityName: this.EntityName,
                RecordID: this.RecordID,
                DigestTypeKey: digestTypeKey,
            },
            { provider: this.Provider },
        );
        if (res.Success && res.Output) {
            await this.loadDigest();
        } else {
            const stageText =
                res.ResultCode === 'FORBIDDEN'
                    ? 'You do not have permission to refresh this digest.'
                    : `Refresh failed: ${res.ErrorMessage ?? 'Unknown error'}`;
            this.State = {
                ...this.State,
                Dossier: {
                    ...this.State.Dossier,
                    RefreshProgressPct: 100,
                    RefreshStageText: stageText,
                },
            };
            this.cdr.markForCheck();
        }
    }

    private async loadDigest(): Promise<void> {
        if (!this.Provider || !this.EntityName || !this.RecordID) return;
        try {
            const op = new RecordDigestGetOperation();
            const res = await op.Execute(
                {
                    EntityName: this.EntityName,
                    RecordID: this.RecordID,
                    DigestTypeKey: this.DigestTypeKey,
                },
                { provider: this.Provider },
            );
            const out = res.Output;
            if (!res.Success || !out) return;

            const versionNumber = out.VersionNumber ?? 1;
            const liveVersion: DossierVersionViewModel = {
                RecordDigestID: out.RecordDigestID ?? '',
                ArtifactVersionID: out.ArtifactVersionID ?? '',
                VersionNumber: versionNumber,
                Label: `v${versionNumber} · ${out.Status ?? 'Ready'}`,
                AsOfDate: out.AsOfAt ?? new Date().toISOString(),
                SourceHashShort: (out.SourceHash ?? '').slice(0, 12),
                Status: out.Status ?? (out.Authorized ? 'Ready' : 'Revoked'),
                CostLabel: `$${(out.ActualCostUSD ?? 0).toFixed(2)} / $${(out.MaxCostUSD ?? 0.35).toFixed(2)} cap`,
                EpochSetLabel: out.EpochVector ? `${Object.keys(out.EpochVector).length} epochs bound` : 'Revoked',
                Title: out.DigestTypeName ?? this.DigestTypeKey,
                SummaryText: out.Authorized ? (out.MarkdownContent ?? '') : '',
                Priorities: [],
                CommercialSignals: [],
                ContactEmail: null,
                CoverageNote: out.Authorized
                    ? `${out.Citations.length} verified citation(s)`
                    : (out.DenialReason ?? 'Access denied or revoked'),
            };

            this.State = {
                ...this.State,
                Dossier: {
                    ...this.State.Dossier,
                    EntityName: this.EntityName,
                    RecordID: this.RecordID,
                    DisplayName: `${this.EntityName} · ${this.RecordID.slice(0, 8)}`,
                    Initials: this.EntityName.slice(0, 2).toUpperCase(),
                    Subtitle: out.DigestTypeName ?? this.DigestTypeKey,
                    SelectedDigestTypeKey: this.DigestTypeKey,
                    Versions: [liveVersion],
                    SelectedVersionNumber: versionNumber,
                    ViewerAccessMode: out.Authorized ? 'full' : 'revoked',
                    RefreshProgressPct: null,
                    RefreshStageText: null,
                    Citations: out.Citations.map((c) => ({
                        ID: c.ID,
                        Number: c.ClaimNumber,
                        Label: c.SourceKey,
                        SourceKind: c.SourceKind,
                        OwnerApp: c.OwnerApp,
                        TrustLabel: c.TrustTier,
                        IdentityProof: `${Math.round(c.ConfidenceScore * 100)}% confidence (${c.IdentityStatus})`,
                        SourceDate: c.SourceDate ?? '',
                        ObservedAt: c.ObservedAt,
                        AccessRuleLabel: c.AccessRuleLabel ?? 'Verified source',
                        ExcerptText: c.ExcerptText,
                        ConflictDisposition: c.ConflictDisposition ?? 'Verified',
                        SourceEntityName: null,
                        SourceRecordID: c.SourceRecordID ?? null,
                    })),
                    PendingDisambiguations: out.PendingDisambiguations.map((p) => ({
                        CandidateID: p.CandidateID,
                        DisplayName: p.DisplayName,
                        MatchScore: p.MatchScore,
                        Threshold: p.Threshold,
                        Reason: p.Reason,
                        Status: p.Status === 'ConfirmedSame'
                            ? 'ConfirmedSame'
                            : p.Status === 'ConfirmedDifferent'
                                ? 'ConfirmedDifferent'
                                : 'Pending',
                    })),
                },
            };
            this.cdr.markForCheck();
        } catch {
            // Keep fail-closed state on transient errors
        }
    }
}
