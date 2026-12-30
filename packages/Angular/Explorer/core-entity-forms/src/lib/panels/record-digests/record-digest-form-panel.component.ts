import { ChangeDetectorRef, Component, OnDestroy, OnInit, inject } from '@angular/core';
import {
    type IMetadataProvider,
    LogError,
    Metadata,
} from '@memberjunction/core';
import {
    RecordDigestGetHistoryOperation,
    RecordDigestGetOperation,
    type RecordDigestGetHistoryOutput,
} from '@memberjunction/core-entities';
import { RegisterClassEx, UUIDsEqual } from '@memberjunction/global';
import { BaseFormPanel } from '@memberjunction/ng-base-forms';
import { RecordDigestDrawerService } from './record-digest-drawer.service';
import {
    EnsureDigestTypesLoaded,
    GetActiveDigestTypesForEntitySync,
    GetCachedDigestTypeByKeySync,
    OnRecordDigestUpdated,
} from './record-digest-type-cache';

const MAX_PANEL_DIGEST_CARDS = 5; // Bound summary card rows on entity forms to the 5 most recent active digest types
const MAX_PANEL_HISTORY_FETCH = 25; // Fetch up to 25 authorized history versions before deduplicating to latest per type

/** View model for one active Ready digest card shown in {@link RecordDigestFormPanel}. */
export interface RecordDigestSummaryCard {
    ID: string;
    DigestTypeKey: string;
    DigestTypeName: string;
    VersionNumber: number;
    AsOfAt: Date | string | null;
    CitationCountLabel: string;
    Snippet: string;
}

/**
 * Extracts a clean prose snippet from validated Record Digest Markdown,
 * skipping headings (`#`), horizontal rules (`---`), and italicized metadata lines (`*As of ...*`).
 */
export function ExtractDigestSummarySnippet(markdown: string | null | undefined): string {
    if (!markdown) {
        return '';
    }
    const lines = markdown.split('\n').map((l) => l.trim());
    for (const line of lines) {
        if (!line) continue;
        if (line.startsWith('#')) continue;
        if (line.startsWith('>')) continue; // Skip partial-digest or grounding blockquote notices (H8)
        if (/^[-*_]{3,}$/.test(line)) continue;
        if (/^\*[^*]+\*$/.test(line) || /^_[^_]+_$/.test(line)) continue;
        const cleaned = line
            .replace(/^[-*•]\s+/, '')
            .replace(/\*\*(.+?)\*\*/g, '$1')
            .replace(/\*(.+?)\*/g, '$1')
            .replace(/\[(\d+)\]/g, '')
            .replace(/\s{2,}/g, ' ')
            .trim();
        if (cleaned.length > 0) {
            return cleaned;
        }
    }
    return '';
}

/**
 * Wildcard entity-agnostic form panel (`entity: '*'`, `slot: 'after-fields'`).
 *
 * Strictly self-hiding (`0 DOM`) unless:
 * 1. The entity has >= 1 active `MJ: Record Digest Types` row (checked via cached catalog), AND
 * 2. The specific `(EntityID, RecordID)` has >= 1 authorized non-revoked Ready digest via `RecordDigest.GetHistory`.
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
export class RecordDigestFormPanel extends BaseFormPanel implements OnInit, OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private readonly drawerService = inject(RecordDigestDrawerService);

    public ActiveDigests: RecordDigestSummaryCard[] = [];
    private loadSequence = 0;
    private destroyed = false;
    private unsubscribeUpdated: (() => void) | null = null;

    public async ngOnInit(): Promise<void> {
        this.unsubscribeUpdated = OnRecordDigestUpdated(({ EntityID, RecordID }) => {
            if (this.destroyed) {
                return;
            }
            const currentEntityId = this.Record?.EntityInfo?.ID;
            const currentRecordId = this.Record?.PrimaryKey?.ToCompactURLSegment();
            if (currentEntityId && currentRecordId && UUIDsEqual(currentEntityId, EntityID) && currentRecordId === RecordID) {
                void this.Refresh();
            }
        });
        await this.Refresh();
    }

    public ngOnDestroy(): void {
        this.destroyed = true;
        this.loadSequence++;
        this.unsubscribeUpdated?.();
        this.unsubscribeUpdated = null;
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
        if (this.destroyed || sequence !== this.loadSequence) {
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
            const rows = await this.loadAuthorizedReadyDigests(provider, entityInfo.Name, recordId);
            if (this.destroyed || sequence !== this.loadSequence) {
                return;
            }
            if (rows.length === 0) {
                this.ActiveDigests = [];
                this.cdr.markForCheck();
                return;
            }

            const cards = this.mapSummaryCards(provider, entityInfo.ID, rows);
            await this.hydrateTopSnippet(provider, entityInfo.Name, recordId, cards[0]);
            if (this.destroyed || sequence !== this.loadSequence) {
                return;
            }
            this.ActiveDigests = cards;
            this.cdr.markForCheck();
        } catch (err) {
            if (this.destroyed || sequence !== this.loadSequence) {
                return;
            }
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
            InitialRecordDigestID: card.ID,
            InitialVersionNumber: card.VersionNumber,
            AutoRefresh: autoRefresh,
            OnDigestUpdated: () => {
                if (!this.destroyed) {
                    void this.Refresh();
                }
            },
        });
    }

    private resolveProvider(): IMetadataProvider {
        return this.FormComponent?.ProviderToUse ?? this.Record?.ProviderToUse ?? Metadata.Provider;
    }

    private async loadAuthorizedReadyDigests(
        provider: IMetadataProvider,
        entityName: string,
        recordId: string,
    ): Promise<RecordDigestGetHistoryOutput['Versions']> {
        const res = await new RecordDigestGetHistoryOperation().Execute(
            {
                EntityName: entityName,
                RecordID: recordId,
                MaxVersions: MAX_PANEL_HISTORY_FETCH,
            },
            { provider },
        );
        if (!res.Success || !res.Output?.Versions) {
            return [];
        }
        // Keep only the latest non-revoked Ready/Limited version per active DigestTypeKey
        const latestByType = new Map<string, RecordDigestGetHistoryOutput['Versions'][number]>();
        for (const v of res.Output.Versions) {
            if (v.IsRevoked || (v.Status !== 'Ready' && v.Status !== 'Limited') || !v.DigestTypeKey) {
                continue;
            }
            const k = v.DigestTypeKey.toLowerCase();
            if (!latestByType.has(k)) {
                latestByType.set(k, v);
            }
            if (latestByType.size >= MAX_PANEL_DIGEST_CARDS) {
                break;
            }
        }
        return Array.from(latestByType.values());
    }

    private mapSummaryCards(
        provider: IMetadataProvider,
        entityId: string,
        rows: RecordDigestGetHistoryOutput['Versions'],
    ): RecordDigestSummaryCard[] {
        return rows.map((row) => {
            const typeMeta = GetCachedDigestTypeByKeySync(provider, entityId, row.DigestTypeKey);
            return {
                ID: row.RecordDigestID,
                DigestTypeKey: row.DigestTypeKey,
                DigestTypeName: typeMeta?.Name ?? row.DigestTypeKey,
                VersionNumber: Number(row.VersionNumber ?? 1),
                AsOfAt: row.AsOfAt ?? null,
                CitationCountLabel: 'MJ Doc Linked',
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
            card.Snippet = ExtractDigestSummarySnippet(out.MarkdownContent);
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
