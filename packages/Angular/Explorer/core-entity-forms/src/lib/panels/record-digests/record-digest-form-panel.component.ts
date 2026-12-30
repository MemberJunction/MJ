import { ChangeDetectorRef, Component, OnInit, inject } from '@angular/core';
import {
    type IMetadataProvider,
    type IRunViewProvider,
    LogError,
    Metadata,
    RunView,
} from '@memberjunction/core';
import { RecordDigestGetOperation } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClassEx } from '@memberjunction/global';
import { BaseFormPanel } from '@memberjunction/ng-base-forms';
import { RecordDigestDrawerService } from './record-digest-drawer.service';
import {
    EnsureDigestTypesLoaded,
    GetActiveDigestTypesForEntitySync,
    GetCachedDigestTypeByIdSync,
} from './record-digest-type-cache';

const MAX_PANEL_DIGEST_ROWS = 5; // Bound summary card rows on entity forms to the 5 most recent Ready digests

interface SimpleReadyDigestRow {
    ID: string;
    RecordDigestTypeID: string;
    VersionNumber: number;
    AsOfAt: Date | string | null;
    Status: string;
    SourceCount: number;
}

/** View model for one active Ready digest card shown in {@link RecordDigestFormPanel}. */
export interface RecordDigestSummaryCard {
    ID: string;
    RecordDigestTypeID: string;
    DigestTypeKey: string;
    DigestTypeName: string;
    VersionNumber: number;
    AsOfAt: Date | string | null;
    CitationCountLabel: string;
    Snippet: string;
}

/**
 * Wildcard entity-agnostic form panel (`entity: '*'`, `slot: 'after-fields'`).
 *
 * Strictly self-hiding (`0 DOM`) unless:
 * 1. The entity has >= 1 active `MJ: Record Digest Types` row (checked via cached catalog), AND
 * 2. The specific `(EntityID, RecordID)` has >= 1 active `Ready` digest row.
 *
 * Respects MJ's built-in "Manage this form" hide controls automatically via `BaseFormPanel`.
 */
@RegisterClassEx(BaseFormPanel, {
    key: 'record-digests:summary',
    skipNullKeyWarning: true,
    metadata: {
        entity: '*',
        slot: 'after-fields',
        sortKey: 20,
        contributionKey: 'mj-record-digests-summary',
    },
})
@Component({
    standalone: false,
    selector: 'mj-record-digest-form-panel',
    templateUrl: './record-digest-form-panel.component.html',
    styleUrls: ['./record-digest-form-panel.component.css'],
})
export class RecordDigestFormPanel extends BaseFormPanel implements OnInit {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly drawerService = inject(RecordDigestDrawerService);

    public ActiveDigests: RecordDigestSummaryCard[] = [];
    private loadSequence = 0;

    public async ngOnInit(): Promise<void> {
        await this.Refresh();
    }

    public override OnRecordRefreshed(): void {
        void this.Refresh();
    }

    public async Refresh(): Promise<void> {
        const sequence = ++this.loadSequence;
        const entityInfo = this.Record?.EntityInfo ?? null;
        const recordId = this.Record?.PrimaryKey?.ToCompactURLSegment() ?? '';
        if (!this.Record?.IsSaved || !entityInfo || !recordId) {
            this.ActiveDigests = [];
            this.cdr.markForCheck();
            return;
        }

        const provider = this.resolveProvider();
        await EnsureDigestTypesLoaded(provider);
        if (sequence !== this.loadSequence) {
            return;
        }

        // Zero per-record network queries on entities with 0 configured digest types.
        const eligibleTypes = GetActiveDigestTypesForEntitySync(provider, entityInfo.ID) ?? [];
        if (eligibleTypes.length === 0) {
            this.ActiveDigests = [];
            this.cdr.markForCheck();
            return;
        }

        try {
            const rows = await this.loadReadyDigestRows(provider, entityInfo.ID, recordId);
            if (sequence !== this.loadSequence) {
                return;
            }
            if (rows.length === 0) {
                this.ActiveDigests = [];
                this.cdr.markForCheck();
                return;
            }

            const cards = this.mapSummaryCards(provider, rows);
            await this.hydrateTopSnippet(provider, entityInfo.Name, recordId, cards[0]);
            if (sequence !== this.loadSequence) {
                return;
            }
            this.ActiveDigests = cards;
            this.cdr.markForCheck();
        } catch (err) {
            LogError(`RecordDigestFormPanel.Refresh failed: ${err instanceof Error ? err.message : String(err)}`);
            this.ActiveDigests = [];
            this.cdr.markForCheck();
        }
    }

    public OpenFullDossier(card: RecordDigestSummaryCard, autoRefresh: boolean): void {
        if (!this.Record || !this.Record.EntityInfo) {
            return;
        }
        this.drawerService.Open({
            Record: this.Record,
            EntityInfo: this.Record.EntityInfo,
            Provider: this.resolveProvider(),
            InitialDigestTypeKey: card.DigestTypeKey,
            AutoRefresh: autoRefresh,
            OnDigestUpdated: () => {
                void this.Refresh();
            },
        });
    }

    private resolveProvider(): IMetadataProvider {
        return this.FormComponent?.ProviderToUse ?? this.Record?.ProviderToUse ?? Metadata.Provider;
    }

    private async loadReadyDigestRows(
        provider: IMetadataProvider,
        entityId: string,
        recordId: string,
    ): Promise<SimpleReadyDigestRow[]> {
        const rv = new RunView(provider as unknown as IRunViewProvider);
        const res = await rv.RunView<SimpleReadyDigestRow>({
            EntityName: 'MJ: Record Digests',
            Fields: ['ID', 'RecordDigestTypeID', 'VersionNumber', 'AsOfAt', 'Status', 'SourceCount'],
            ExtraFilter: `EntityID = '${EscapeSQLString(entityId)}' AND RecordID = '${EscapeSQLString(recordId)}' AND Status = 'Ready'`,
            OrderBy: 'AsOfAt DESC',
            MaxRows: MAX_PANEL_DIGEST_ROWS,
            ResultType: 'simple',
        });
        return res.Success ? (res.Results ?? []) : [];
    }

    private mapSummaryCards(
        provider: IMetadataProvider,
        rows: readonly SimpleReadyDigestRow[],
    ): RecordDigestSummaryCard[] {
        return rows.map((row) => {
            const typeMeta = GetCachedDigestTypeByIdSync(provider, row.RecordDigestTypeID);
            const srcCount = Number(row.SourceCount ?? 0);
            return {
                ID: row.ID,
                RecordDigestTypeID: row.RecordDigestTypeID,
                DigestTypeKey: typeMeta?.TypeKey ?? row.RecordDigestTypeID,
                DigestTypeName: typeMeta?.Name ?? 'Record Digest',
                VersionNumber: Number(row.VersionNumber ?? 1),
                AsOfAt: row.AsOfAt ?? null,
                CitationCountLabel: `${srcCount} source${srcCount === 1 ? '' : 's'}`,
                Snippet: '',
            };
        });
    }

    private async hydrateTopSnippet(
        provider: IMetadataProvider,
        entityName: string,
        recordId: string,
        card: RecordDigestSummaryCard | undefined,
    ): Promise<void> {
        if (!card) {
            return;
        }
        try {
            const res = await new RecordDigestGetOperation().Execute(
                {
                    EntityName: entityName,
                    RecordID: recordId,
                    DigestTypeKey: card.DigestTypeKey,
                    RecordDigestID: card.ID,
                },
                { provider },
            );
            const out = res.Output;
            if (!res.Success || !out || !out.Authorized) {
                return;
            }
            const firstParagraph = (out.MarkdownContent ?? '')
                .split('\n')
                .map((l) => l.trim())
                .find((l) => l.length > 0 && !l.startsWith('#'));
            card.Snippet = firstParagraph ?? '';
            if (out.Citations.length > 0) {
                card.CitationCountLabel = `${out.Citations.length} citation${out.Citations.length === 1 ? '' : 's'}`;
            }
        } catch {
            // Keep lightweight card visible even if snippet fetch fails transiently
        }
    }
}

/** Tree-shaking anchor retained by CoreCustomFormsModule & manifests. */
export function LoadRecordDigestFormPanel(): void {
    // Importing this module executes @RegisterClassEx(BaseFormPanel, ...).
}
