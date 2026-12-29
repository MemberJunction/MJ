import { CompositeKey, RunView, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { BuildPageEmbedRecipeKey, type MJArtifactRenditionEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { SnapshotDigest, SnapshotRowID, type SignedPageArtifactSnapshotEnvelope } from './ArtifactSnapshotSigner.js';

// Keep each worker batch small because EvidenceJSON may contain a full rendered workbook.
const SWEEP_BATCH_SIZE = 50;

export class ArtifactSnapshotStore {
    private constructor(private readonly provider: IMetadataProvider, public readonly SystemUser: UserInfo) {}

    public static async ForProvider(provider: IMetadataProvider): Promise<ArtifactSnapshotStore> {
        const system = await WellKnownUserSource.Instance.GetSystemUser(provider);
        if (!system?.IsActive) throw new Error('Snapshot storage is unavailable.');
        return new ArtifactSnapshotStore(provider, system);
    }

    public async *ActiveBatches(): AsyncGenerator<MJArtifactRenditionEntity[]> {
        let after: CompositeKey | undefined;
        for (;;) {
            const result = await RunView.FromMetadataProvider(this.provider).RunView<MJArtifactRenditionEntity>({
                EntityName: 'MJ: Artifact Renditions', ResultType: 'entity_object', BypassCache: true,
                ExtraFilter: "RecipeKey LIKE 'page-embed:%' AND Status='Ready'", OrderBy: 'ID ASC',
                AfterKey: after, MaxRows: SWEEP_BATCH_SIZE
            }, this.SystemUser);
            if (!result.Success) throw new Error('Unable to scan page snapshots.');
            if (!result.Results.length) return;
            after = result.Results[result.Results.length - 1].PrimaryKey;
            yield result.Results;
            if (result.Results.length < SWEEP_BATCH_SIZE) return;
        }
    }

    public async Load(versionID: string, blockID: string): Promise<MJArtifactRenditionEntity | null> {
        const key = BuildPageEmbedRecipeKey(versionID, blockID);
        const result = await RunView.FromMetadataProvider(this.provider).RunView<MJArtifactRenditionEntity>({
            EntityName: 'MJ: Artifact Renditions', ResultType: 'entity_object', BypassCache: true,
            ExtraFilter: "RecipeKey='" + EscapeSQLString(key) + "'"
        }, this.SystemUser);
        if (!result.Success || result.Results.length > 1) throw new Error('Cannot uniquely resolve snapshot.');
        const row = result.Results[0];
        if (row && !UUIDsEqual(row.ID, SnapshotRowID(versionID, blockID))) throw new Error('Inconsistent snapshot identity.');
        return row ?? null;
    }

    public async Save(envelope: SignedPageArtifactSnapshotEnvelope, expectedDigest?: string): Promise<void> {
        const { Approval: approval, CapturedAt } = envelope.Payload;
        const { PageVersionID, BlockID } = approval;
        let row = await this.Load(PageVersionID, BlockID);
        if (expectedDigest && (row?.Status !== 'Ready' || row.InputDigest !== expectedDigest)) throw new Error('Stale refresh.');
        if (!row) {
            row = await this.provider.GetEntityObject<MJArtifactRenditionEntity>('MJ: Artifact Renditions', this.SystemUser);
            row.NewRecord();
            row.ID = SnapshotRowID(PageVersionID, BlockID);
            row.RecipeKey = BuildPageEmbedRecipeKey(PageVersionID, BlockID);
            row.MediaKind = 'Other';
            row.Format = 'json';
            row.ContainsRestrictedData = false;
        }
        row.SourceArtifactVersionID = approval.Artifact.ArtifactVersionID;
        row.RequestedByUserID = approval.PublisherUserID;
        row.InputDigest = SnapshotDigest(envelope.Payload);
        row.EvidenceJSON = JSON.stringify(envelope);
        row.FileID = null;
        row.OutputArtifactVersionID = null;
        row.Status = 'Ready';
        row.CompletedAt = new Date(CapturedAt);
        if (!await row.Save({ SkipRecordChanges: true })) {
            const current = await this.Load(PageVersionID, BlockID);
            if (current?.Status === 'Ready' && current.EvidenceJSON === row.EvidenceJSON) return;
            throw new Error(row.LatestResult?.CompleteMessage || 'Snapshot save failed.');
        }
    }

    public async WithdrawSnapshot(versionID: string, blockID: string, expectedDigest?: string): Promise<boolean> {
        const row = await this.Load(versionID, blockID);
        if (!row || row.Status !== 'Ready' || (expectedDigest && row.InputDigest !== expectedDigest)) return false;
        await this.WithdrawRow(row);
        return true;
    }

    public async WithdrawRow(row: MJArtifactRenditionEntity): Promise<void> {
        row.Status = 'Cancelled';
        row.EvidenceJSON = null;
        if (!await row.Save({ SkipRecordChanges: true })) throw new Error(row.LatestResult?.CompleteMessage || 'Snapshot withdrawal failed.');
    }
}
