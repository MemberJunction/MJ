import { describe, expect, it } from 'vitest';
import { IndexByUUID } from '@memberjunction/global';
import { SharedFieldID, SharedObjectID } from '../SharedCatalogIDs';

const DECLARED_OBJECT = { ID: 'A1B2C3D4-0000-4000-8000-000000000001', MetadataSource: 'Declared' as const };
const DISCOVERED_OBJECT = { ID: 'A1B2C3D4-0000-4000-8000-000000000002', MetadataSource: 'Discovered' as const };
const SHARED_OBJECTS = IndexByUUID([DECLARED_OBJECT, DISCOVERED_OBJECT]);

describe('SharedObjectID', () => {
    it('gives the ID of a declared shared object', () => {
        expect(SharedObjectID(DECLARED_OBJECT, SHARED_OBJECTS)).toBe(DECLARED_OBJECT.ID);
    });
    it('gives null for a shared object that discovery made', () => {
        expect(SharedObjectID(DISCOVERED_OBJECT, SHARED_OBJECTS)).toBeNull();
    });
    it('gives the linked ID of a per-connection object that matches a declared object', () => {
        const row = { ID: 'FFFF0000-0000-4000-8000-000000000009', MetadataSource: 'Declared' as const, CompanyIntegrationID: 'C0', IntegrationObjectID: DECLARED_OBJECT.ID.toLowerCase() };
        expect(SharedObjectID(row, SHARED_OBJECTS)).toBe(DECLARED_OBJECT.ID);
    });
    it('gives null for a per-connection object with no link', () => {
        const row = { ID: 'FFFF0000-0000-4000-8000-000000000009', MetadataSource: 'Discovered' as const, CompanyIntegrationID: 'C0', IntegrationObjectID: null };
        expect(SharedObjectID(row, SHARED_OBJECTS)).toBeNull();
    });
    it('gives null for a per-connection object linked to a discovered shared object', () => {
        const row = { ID: 'FFFF0000-0000-4000-8000-000000000009', MetadataSource: 'Declared' as const, CompanyIntegrationID: 'C0', IntegrationObjectID: DISCOVERED_OBJECT.ID };
        expect(SharedObjectID(row, SHARED_OBJECTS)).toBeNull();
    });
});

describe('SharedFieldID', () => {
    const declaredField = { ID: 'B1B2C3D4-0000-4000-8000-000000000001', MetadataSource: 'Declared' as const };
    const sharedFields = IndexByUUID([declaredField]);
    it('gives the ID of a declared shared field', () => {
        expect(SharedFieldID(declaredField, sharedFields)).toBe(declaredField.ID);
    });
    it('gives the linked ID of a per-connection field', () => {
        const row = { ID: 'EEEE0000-0000-4000-8000-000000000001', MetadataSource: 'Declared' as const, CompanyIntegrationObjectID: 'X', IntegrationObjectFieldID: declaredField.ID };
        expect(SharedFieldID(row, sharedFields)).toBe(declaredField.ID);
    });
    it('gives null for a per-connection field with no link', () => {
        const row = { ID: 'EEEE0000-0000-4000-8000-000000000001', MetadataSource: 'Declared' as const, CompanyIntegrationObjectID: 'X', IntegrationObjectFieldID: null };
        expect(SharedFieldID(row, sharedFields)).toBeNull();
    });
});
