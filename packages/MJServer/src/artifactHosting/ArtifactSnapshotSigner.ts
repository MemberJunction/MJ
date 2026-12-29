import { createHash, createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import { v5 as uuidV5 } from 'uuid';
import type { IMetadataProvider } from '@memberjunction/core';
import {
    BuildPageEmbedRecipeKey, RegisterPageEmbedEvidenceVerifier, type ApprovedMediaBinding,
    type ArtifactEmbedSnapshotEnvelope, type MJArtifactRenditionEntity
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import type { ArtifactRenderModel, PageJsonValue } from '@memberjunction/public-pages-core';

export type AssetBinding = ApprovedMediaBinding & { SizeBytes: number | null };
type SharedPayload = ArtifactEmbedSnapshotEnvelope<ArtifactRenderModel>['Payload'];
export type SnapshotPayload = Omit<SharedPayload, 'Media'> & {
    ReapprovalRequired?: boolean;
    AuthorizedAt: string;
    ExpiresAt: string;
    SourceFingerprint: string;
    Media: AssetBinding[];
    SvgAssets: Record<string, string>;
};
export interface SignedPageArtifactSnapshotEnvelope {
    Payload: SnapshotPayload;
    Signature: string;
}
type Binding = Pick<MJArtifactRenditionEntity, 'RecipeKey' | 'SourceArtifactVersionID' | 'Status' | 'EvidenceJSON'>;
export type SnapshotRow = Binding & Pick<MJArtifactRenditionEntity, 'ID' | 'InputDigest'>;

// Allow a single missed five-minute authorization sweep before refusing delivery.
export const AUTHORIZATION_WINDOW_MS = 10 * 60_000;

export function CanonicalSnapshotJson(input: object): string {
    return JSON.stringify(input, (_name: string, value: PageJsonValue) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    });
}

export function SnapshotDigest(input: object | string): string {
    return createHash('sha256').update(typeof input === 'string' ? input : CanonicalSnapshotJson(input)).digest('hex');
}

// BuildPageEmbedRecipeKey includes the normalized version UUID and block ID in the name.
// SQL Server sequential GUIDs are valid MJ identifiers but cannot serve as RFC UUID namespaces.
const SNAPSHOT_ROW_NAMESPACE = 'bdb8a6d4-ea48-4445-a4f9-fa04c326d491';

export function SnapshotRowID(versionID: string, blockID: string): string {
    return uuidV5(BuildPageEmbedRecipeKey(versionID, blockID), SNAPSHOT_ROW_NAMESPACE);
}

export class ArtifactSnapshotSigner {
    private readonly key?: Buffer;
    constructor(secret = process.env.MJ_FROZEN_BLOCK_HMAC_SECRET,
        public readonly EnvironmentID = process.env.MJ_ENVIRONMENT_ID || process.env.DB_DATABASE || 'default') {
        if (secret && Buffer.byteLength(secret.trim()) >= 32) {
            this.key = Buffer.from(hkdfSync('sha256', secret, EnvironmentID, 'mj-pages-artifact-snapshot-v1', 32));
        }
    }

    public RequireConfigured(): void {
        if (!this.key) throw new Error('Page snapshot signing is unavailable.');
    }

    public Sign(payload: SnapshotPayload): SignedPageArtifactSnapshotEnvelope {
        if (!this.key || payload.Approval.EnvironmentID !== this.EnvironmentID) throw new Error('Page snapshot signing is unavailable.');
        return { Payload: payload, Signature: createHmac('sha256', this.key).update(CanonicalSnapshotJson(payload)).digest('hex') };
    }

    public Verify(envelope: SignedPageArtifactSnapshotEnvelope): boolean {
        try {
            if (!this.key || typeof envelope?.Signature !== 'string' || !/^[a-f0-9]{64}$/.test(envelope.Signature)) return false;
            const expected = this.Sign(envelope.Payload);
            return timingSafeEqual(Buffer.from(expected.Signature, 'hex'), Buffer.from(envelope.Signature, 'hex')) &&
                envelope.Payload.Approval.SchemaVersion === 1;
        } catch { return false; }
    }

    public Read(row: SnapshotRow): SignedPageArtifactSnapshotEnvelope | null {
        const envelope = this.readEvidence(row);
        if (!envelope) return null;
        const approval = envelope.Payload.Approval;
        if (!UUIDsEqual(row.ID, SnapshotRowID(approval.PageVersionID, approval.BlockID)) ||
            row.InputDigest !== SnapshotDigest(envelope.Payload)) return null;
        return envelope;
    }

    private readEvidence(row: Binding): SignedPageArtifactSnapshotEnvelope | null {
        try {
            if (row.Status !== 'Ready' || !row.EvidenceJSON) return null;
            const envelope: SignedPageArtifactSnapshotEnvelope = JSON.parse(row.EvidenceJSON);
            if (!this.Verify(envelope)) return null;
            const { Approval: approval } = envelope.Payload;
            if (!UUIDsEqual(approval.Artifact.ArtifactVersionID, row.SourceArtifactVersionID) ||
                row.RecipeKey !== BuildPageEmbedRecipeKey(approval.PageVersionID, approval.BlockID)) return null;
            return envelope;
        } catch { return null; }
    }

    public Register(provider: IMetadataProvider): void {
        RegisterPageEmbedEvidenceVerifier(provider, row => this.readEvidence(row));
    }
}

export function IsFreshSnapshot(payload: SnapshotPayload, now: Date): boolean {
    const age = now.getTime() - Date.parse(payload.AuthorizedAt);
    return age >= 0 && age <= AUTHORIZATION_WINDOW_MS && Date.parse(payload.ExpiresAt) > now.getTime();
}
