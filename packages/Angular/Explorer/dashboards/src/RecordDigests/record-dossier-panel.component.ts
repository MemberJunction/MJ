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
    type RecordDigestWorkspaceState,
} from '@memberjunction/record-digests-core';
import type { RecordDigestOpenRecordEvent } from '@memberjunction/ng-record-digests';

/**
 * Embeddable L3A Record Dossier panel for any entity form or detail drawer.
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
            this.State = {
                ...this.State,
                Dossier: {
                    ...this.State.Dossier,
                    EntityName: this.EntityName,
                    RecordID: this.RecordID,
                    SelectedDigestTypeKey: this.DigestTypeKey,
                    ViewerAccessMode: out.Authorized ? 'full' : 'revoked',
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
                },
            };
            this.cdr.markForCheck();
        } catch {
            // Keep existing state on transient errors
        }
    }
}
