import { describe, expect, it } from 'vitest';
import {
    BuildArtifactEmbedBlockDigest, SanitizeArtifactEmbedProps, ValidateArtifactEmbedProps,
    type ArtifactEmbedProps, type PageJsonObject
} from '../index.js';

const ids = { ArtifactID: '6d6f847e-e559-4ff7-b5fd-9317b790c273', VersionID: '4d6c1541-84db-431a-b814-88caa684b1c0' };
const props: ArtifactEmbedProps = { ...ids, Audience: 'Public' };

describe('artifact policy', () => {
    it('requires exact pinned IDs and defaults public content to a frameless frozen snapshot', () => {
        expect(SanitizeArtifactEmbedProps(props)).toEqual({ ...props, EmbedChrome: 'content-only', SnapshotPolicy: { Mode: 'Frozen' } });
        expect(ValidateArtifactEmbedProps({ Audience: 'Public' })).toHaveLength(2);
    });
    it.each(['Hourly', 'Daily', 'Weekly'])('supports the %s preset', Frequency => {
        const input = { ...props, SnapshotPolicy: { Mode: 'Scheduled', Schedule: { Frequency } } };
        expect(SanitizeArtifactEmbedProps(input)).toMatchObject(input);
    });
    it.each([14, 15, 15.5, 10080, 10081, Infinity, NaN, '60', null])('requires bounded whole custom minutes %j', IntervalMinutes => {
        const Schedule = { Frequency: 'Custom', IntervalMinutes };
        const value = { ...props, SnapshotPolicy: { Mode: 'Scheduled', Schedule } };
        expect(!!SanitizeArtifactEmbedProps(value)).toBe(IntervalMinutes === 15 || IntervalMinutes === 10080);
    });
    it('never projects private labels and forbids even a frozen policy on authenticated blocks', () => {
        const input = { ...ids, Audience: 'Authenticated', Title: 'private', AltText: 'private', ApprovedColumns: { src: ['Salary'] } };
        expect(SanitizeArtifactEmbedProps(input)).toEqual({ ...ids, Audience: 'Authenticated' });
        expect(SanitizeArtifactEmbedProps({ ...input, SnapshotPolicy: { Mode: 'Frozen' } })).toBeNull();
    });
    const invalid: PageJsonObject[] = [
        { ArtifactID: 'not-an-id' }, { VersionID: '' }, { RenditionID: null }, { Audience: 'Everyone' },
        { EmbedChrome: 'rich' }, { MediaPlayback: { Loop: 1 } }, { MediaPlayback: { Src: 'url' } },
        { Mode: 'Live' }, { Live: true }, { SnapshotPolicy: { Mode: 'Live' } },
        { SnapshotPolicy: { Mode: 'Scheduled' } }, { SnapshotPolicy: { Mode: 'Frozen', Schedule: {} } },
        { SnapshotPolicy: { Mode: 'Scheduled', Schedule: { Frequency: 'Weekly', IntervalMinutes: 16 } } },
        { AuthenticatedMode: 'Live' }, { PublisherUserID: ids.ArtifactID }, { Snapshot: {} }, { StreamUrl: '/url' },
        { ApprovedColumns: { table: [null] } }, { ApprovedColumns: { constructor: ['unsafe'] } }
    ];
    it.each(invalid)('refuses invalid or undeclared inputs %j before normalization', patch => {
        const value = { ...props, ...patch };
        expect(ValidateArtifactEmbedProps(value).length).toBeGreaterThan(0);
        expect(SanitizeArtifactEmbedProps(value)).toBeNull();
        expect(() => BuildArtifactEmbedBlockDigest(value)).toThrow();
    });
    it('canonicalizes nested keys, preserves projected column order and binds security settings', () => {
        const a = { ...props, ApprovedColumns: { a: ['Name', 'Cost'], b: ['Amount'] }, MediaPlayback: { Loop: true, ShowControls: false } };
        const b = { MediaPlayback: { ShowControls: false, Loop: true }, ApprovedColumns: { b: ['Amount'], a: ['Name', 'Cost'] }, ...props };
        const digest = BuildArtifactEmbedBlockDigest(a);
        expect(BuildArtifactEmbedBlockDigest(b)).toBe(digest);
        for (const change of [{ Audience: 'Both' }, { VersionID: ids.ArtifactID }, { RenditionID: ids.VersionID },
            { ApprovedColumns: { a: ['Cost', 'Name'], b: ['Amount'] } }, { EmbedChrome: 'full' }]) {
            expect(BuildArtifactEmbedBlockDigest({ ...a, ...change })).not.toBe(digest);
        }
    });
});
