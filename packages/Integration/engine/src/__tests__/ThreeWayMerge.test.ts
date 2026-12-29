/**
 * A push-only (`DestToSource`) field in the outbound merge. A pull never reads one, so the snapshot has no
 * ancestor for it and the ordinary both-sides-changed rule would hand every edit to the vendor (MJ#6171).
 */
import { describe, expect, it } from 'vitest';
import { ComputeThreeWayFieldMerge, type ThreeWayMergeOptions } from '../ThreeWayMerge.js';

type Side = Record<string, unknown>;

const merge = (base: Side, ours: unknown, theirs: unknown, overrides: Partial<ThreeWayMergeOptions> = {}) => ComputeThreeWayFieldMerge({
    Base: base,
    Ours: { Tier: ours },
    Theirs: { tier: theirs },
    FieldMappings: [{ SourceFieldName: 'tier', DestinationFieldName: 'Tier', Direction: 'DestToSource' }],
    ConflictResolution: 'SourceWins',
    ...overrides,
});

describe('ComputeThreeWayFieldMerge: push-only fields', () => {
    it.each(['SourceWins', 'DestWins', 'MostRecent', 'Manual'])('pushes the local value and reports no conflict under %s', ConflictResolution => {
        expect(merge({}, 'Gold', 'Silver', { ConflictResolution, MostRecentWinner: 'external' }))
            .toMatchObject({ Action: 'proceed', MergedFields: { tier: 'Gold' }, ConflictFields: [], ManualConflict: false });
    });

    it.each([
        ['both sides moved', 'Bronze'],
        ['only the vendor moved', 'Gold'],
    ])('pushes over a snapshot written before pulls skipped push-only fields: %s', (_name, base) => {
        expect(merge({ Tier: base }, 'Gold', 'Silver').MergedFields).toEqual({ tier: 'Gold' });
    });

    it('sends nothing when the vendor already has the value', () => {
        expect(merge({}, 'Gold', 'Gold').MergedFields).toEqual({});
    });

    it.each([null, undefined])('does not blank a vendor value with a local %s that was never a value', ours => {
        expect(merge({}, ours, 'Silver').MergedFields).toEqual({});
    });

    it.each([{}, { Tier: null }, { Tier: '' }])('preserves vendor data when MJ starts empty (snapshot %o)', base => {
        expect(merge(base, '', 'Silver').MergedFields).toEqual({});
        expect(merge(base, null, 'Silver').MergedFields).toEqual({});
    });

    it.each([null, ''])('sends a value cleared to %o when the snapshot shows there was one', ours => {
        expect(merge({ Tier: 'Silver' }, ours, 'Silver').MergedFields).toEqual({ tier: ours });
    });

    it.each([0, false])('sends %o, which is a value and not a blank', ours => {
        expect(merge({}, ours, 'Silver').MergedFields).toEqual({ tier: ours });
    });

    it('never takes the vendor value when applying inbound changes', () => {
        expect(merge({}, 'Gold', 'Silver', { OutputKeyMode: 'destination' }).MergedFields).toEqual({ Tier: 'Gold' });
    });

    it.each(['Both', undefined] as const)('leaves a field with direction %s to the conflict policy', Direction => {
        const FieldMappings = [{ SourceFieldName: 'tier', DestinationFieldName: 'Tier', Direction }];
        expect(merge({ Tier: 'Bronze' }, 'Gold', 'Silver', { FieldMappings })).toMatchObject({ MergedFields: {}, ConflictFields: ['Tier'] });
        expect(merge({ Tier: 'Bronze' }, 'Gold', 'Silver', { FieldMappings, ConflictResolution: 'DestWins' }).MergedFields).toEqual({ tier: 'Gold' });
    });
});

describe('ComputeThreeWayFieldMerge: field name case', () => {
    const FieldMappings = [{ SourceFieldName: 'tier', DestinationFieldName: 'TIER', Direction: 'Both' as const }];

    it('finds the MJ and snapshot values whatever the case of the destination name', () => {
        expect(merge({ tier: 'Gold' }, 'Gold', 'Silver', { FieldMappings, ConflictResolution: 'DestWins' })).toMatchObject({ MergedFields: {}, ConflictFields: [] });
        expect(merge({ tier: 'Bronze' }, 'Gold', 'Bronze', { FieldMappings }).MergedFields).toEqual({ tier: 'Gold' });
    });

    it('reads the vendor value by its exact name', () => {
        const Theirs = { Tier: 'Other', tier: 'Silver' };
        expect(merge({ Tier: 'Silver' }, 'Gold', undefined, { FieldMappings, Theirs }).MergedFields).toEqual({ tier: 'Gold' });
    });
});
