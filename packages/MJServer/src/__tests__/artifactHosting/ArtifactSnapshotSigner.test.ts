import { createHmac, hkdfSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ArtifactSnapshotSigner, CanonicalSnapshotJson, IsFreshSnapshot, SnapshotRowID } from '../../artifactHosting/ArtifactSnapshotSigner.js';
import { BLOCK, EvidenceRow, NOW, Payload, SECRET, VERSION } from './fixture.js';

describe('Page artifact approval integrity', () => {
    const signer = new ArtifactSnapshotSigner(SECRET, 'sandbox');
    it('binds a SQL Server sequential page version ID and block independent of UUID casing', () => {
        const sequential = 'E0EFC5E2-C8A8-EF11-88CF-002248306D26';
        const id = SnapshotRowID(sequential, BLOCK);
        expect(id).toBe(SnapshotRowID(sequential.toLowerCase(), BLOCK));
        expect(id).not.toBe(SnapshotRowID(VERSION, BLOCK));
        expect(id).not.toBe(SnapshotRowID(sequential, 'another'));
    });
    it('uses domain-separated HKDF and canonical JSON independently of insertion order', () => {
        const payload = Payload(signer);
        const envelope = signer.Sign(payload);
        const key = hkdfSync('sha256', SECRET, 'sandbox', 'mj-pages-artifact-snapshot-v1', 32);
        expect(envelope.Signature).toBe(createHmac('sha256', Buffer.from(key)).update(CanonicalSnapshotJson(payload)).digest('hex'));
        expect(CanonicalSnapshotJson({ b: [1, 2], a: { z: 3, y: true } })).toBe('{"a":{"y":true,"z":3},"b":[1,2]}');
        expect(signer.Verify(envelope)).toBe(true);
        expect(new ArtifactSnapshotSigner(SECRET, 'other').Verify(envelope)).toBe(false);
    });
    it.each(['', 'short', ' '.repeat(40)])('requires a configured signing key', secret => {
        const disabled = new ArtifactSnapshotSigner(secret, 'sandbox');
        expect(() => disabled.Sign(Payload(signer))).toThrow();
        expect(disabled.Verify(signer.Sign(Payload(signer)))).toBe(false);
    });
    for (const [path, fields] of Object.entries({
        Approval: ['PageVersionID', 'PageID', 'BlockID', 'BlockDigest', 'PublisherUserID', 'SnapshotPolicy', 'Sources', 'NestedArtifacts', 'SpecDigest', 'Audience', 'VariantKey'],
        Artifact: ['ArtifactID', 'ArtifactVersionID', 'ContentHash', 'ContentDigest', 'FileID', 'RenditionID'],
        Payload: ['Media', 'Model', 'CapturedAt', 'AuthorizedAt', 'ExpiresAt', 'NextRefreshAt', 'SourceFingerprint', 'SvgAssets', 'State']
    })) {
        it.each(fields)('authenticates ' + path + '.%s', field => {
            const envelope = signer.Sign(Payload(signer));
            const target = path === 'Payload' ? envelope.Payload : path === 'Artifact' ? envelope.Payload.Approval.Artifact : envelope.Payload.Approval;
            Object.assign(target, { [field]: 'changed' });
            expect(signer.Verify(envelope)).toBe(false);
        });
    }
    it.each(['FileID', 'ArtifactID', 'ArtifactVersionID', 'RenditionID', 'ContentType', 'SizeBytes', 'StorageObjectDigest', 'OccurrenceKey'])(
        'binds the media %s to the signed presentation', field => {
            const payload = Payload(signer);
            payload.Media.push({ FileID: 'file', ArtifactID: 'artifact', ArtifactVersionID: 'version', RenditionID: 'rendition',
                Kind: 'Video', ContentType: 'video/mp4', SizeBytes: 2048, StorageObjectDigest: 'digest', OccurrenceKey: 'root' });
            const signed = signer.Sign(payload);
            Object.assign(payload.Media[0], { [field]: 'changed' });
            expect(signer.Verify(signed)).toBe(false);
        });
    it('rejects missing evidence, bad encoding and mismatched row identity independently', () => {
        const payload = Payload(signer);
        const row = EvidenceRow(payload, signer);
        expect(signer.Read(row)?.Payload).toEqual(payload);
        expect(signer.Read({ ...row, InputDigest: 'wrong' })).toBeNull();
        expect(signer.Read({ ...row, ID: SnapshotRowID(VERSION, BLOCK + 'a') })).toBeNull();
        expect(signer.Read({ ...row, EvidenceJSON: null })).toBeNull();
        expect(signer.Verify({ Payload: payload, Signature: 'not hexadecimal' })).toBe(false);
        expect(IsFreshSnapshot(payload, NOW)).toBe(true);
        expect(IsFreshSnapshot(payload, new Date(payload.ExpiresAt))).toBe(false);
        expect(IsFreshSnapshot(payload, new Date(NOW.getTime() - 1))).toBe(false);
    });
});
