import { describe, expect, it } from 'vitest';
import type { BaseEntity } from '@memberjunction/core';
import { IsStatedByMetadataPush, RunAsMetadataPush, SetMetadataPushStatedFields } from '../custom/seededMetadataPush';

describe('fields a metadata file states', () => {
    it('are known for the entity being pushed, during the push only', () => {
        const entity = {} as BaseEntity;
        const other = {} as BaseEntity;
        SetMetadataPushStatedFields(entity, ['AllowMemoryWrite']);

        expect(IsStatedByMetadataPush(entity, 'AllowMemoryWrite')).toBe(false);
        RunAsMetadataPush(() => {
            expect(IsStatedByMetadataPush(entity, 'allowmemorywrite')).toBe(true);
            expect(IsStatedByMetadataPush(entity, 'Name')).toBe(false);
            expect(IsStatedByMetadataPush(other, 'AllowMemoryWrite')).toBe(false);
        });
    });
});
