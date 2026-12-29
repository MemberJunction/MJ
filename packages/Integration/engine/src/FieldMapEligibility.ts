/**
 * Which field maps a pull may use. Everything that reads or writes through a field map during a pull asks
 * here, so the fields requested, the fields written and the fields matched on cannot disagree.
 *
 * They did once: requests skipped push-only maps while mapping and matching used every active one. As soon
 * as the source returned a push-only field for another reason (a record filter, a transform), the pull
 * wrote it over the local value it was meant to be copied from (MJ#6171).
 */
import type { ICompanyIntegrationFieldMap } from './entity-types.js';
import { NormalizeFieldName } from './SyncDirectives.js';
import type { ThreeWayFieldMapping } from './ThreeWayMerge.js';

/** True for an active map that carries a value from the source to MJ. No direction means pull, the column's default. */
export function IsPullEligibleFieldMap(fieldMap: Pick<ICompanyIntegrationFieldMap, 'Status' | 'Direction'>): boolean {
    return fieldMap.Status === 'Active' && fieldMap.Direction !== 'DestToSource';
}

/** True when a pull has at least one field map it may use. False for no field maps at all, which callers treat separately. */
export function HasPullEligibleFieldMaps(fieldMaps: readonly ICompanyIntegrationFieldMap[]): boolean {
    return fieldMaps.some(IsPullEligibleFieldMap);
}

/**
 * The field maps a push sends, with the direction each field really has. A two-way field can be set up as one
 * pull map and one push map of the same pair of fields. It is reported as `Both`, so the conflict policy still
 * decides it, and only a field no pull ever reads is reported as push-only. The MJ field may be spelled in a
 * different case in each map, because MJ resolves it either way. The vendor's name must match exactly.
 */
export function SelectPushFieldMappings(fieldMaps: readonly ICompanyIntegrationFieldMap[]): ThreeWayFieldMapping[] {
    const pullMaps = fieldMaps.filter(IsPullEligibleFieldMap);
    return fieldMaps
        .filter(fm => fm.Direction === 'DestToSource' || fm.Direction === 'Both')
        .map(({ SourceFieldName, DestinationFieldName }) => {
            const isPulled = pullMaps.some(
                pull => pull.SourceFieldName === SourceFieldName
                    && NormalizeFieldName(pull.DestinationFieldName) === NormalizeFieldName(DestinationFieldName)
            );
            return { SourceFieldName, DestinationFieldName, Direction: isPulled ? 'Both' : 'DestToSource' };
        });
}

/**
 * The key field maps a pull can match existing rows on, or none when a part of the configured key is
 * push-only. That part never arrives, and matching on what is left of the key would find other rows.
 */
export function SelectPullKeyFieldMaps(fieldMaps: readonly ICompanyIntegrationFieldMap[]): ICompanyIntegrationFieldMap[] {
    const pulled = new Set(fieldMaps.filter(IsPullEligibleFieldMap).map(fm => fm.DestinationFieldName));
    const keyFields = fieldMaps.filter(fm => fm.IsKeyField && fm.Status === 'Active');
    return keyFields.every(fm => pulled.has(fm.DestinationFieldName)) ? keyFields : [];
}
