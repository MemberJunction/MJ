import type { UUIDMap } from '@memberjunction/global';
import type { MJIntegrationObjectEntity } from '@memberjunction/core-entities';

type MetadataSource = MJIntegrationObjectEntity['MetadataSource'];

/** A catalog row as both catalogs expose it. Per-connection rows also carry their link to the shared row. */
export interface CatalogObjectIdentity {
    ID: string;
    MetadataSource: MetadataSource;
    CompanyIntegrationID?: string;
    IntegrationObjectID?: string | null;
}

/** A catalog field as both catalogs expose it. Per-connection fields also carry their link to the shared field. */
export interface CatalogFieldIdentity {
    ID: string;
    MetadataSource: MetadataSource;
    CompanyIntegrationObjectID?: string;
    IntegrationObjectFieldID?: string | null;
}

/** A shared catalog row: an `MJ: Integration Objects` or `MJ: Integration Object Fields` row. */
export interface SharedCatalogRow {
    ID: string;
    MetadataSource: MetadataSource;
}

/** Shared catalog rows by ID. Build it once with `IndexByUUID` and reuse it for every lookup in a call. */
export type SharedCatalogRowsByID = UUIDMap<SharedCatalogRow>;

function declaredSharedID(linkedID: string | null | undefined, sharedRowsByID: SharedCatalogRowsByID): string | null {
    if (!linkedID) return null;
    const shared = sharedRowsByID.Get(linkedID);
    return shared && shared.MetadataSource === 'Declared' ? shared.ID : null;
}

/**
 * The fixed `MJ: Integration Objects` ID of a catalog object, the same on every install.
 * Null when the object has no declared shared row.
 */
export function SharedObjectID(obj: CatalogObjectIdentity, sharedObjectsByID: SharedCatalogRowsByID): string | null {
    if (obj.CompanyIntegrationID !== undefined) {
        return declaredSharedID(obj.IntegrationObjectID, sharedObjectsByID);
    }
    return obj.MetadataSource === 'Declared' ? obj.ID : null;
}

/** The fixed `MJ: Integration Object Fields` ID of a catalog field, or null. */
export function SharedFieldID(field: CatalogFieldIdentity, sharedFieldsByID: SharedCatalogRowsByID): string | null {
    if (field.CompanyIntegrationObjectID !== undefined) {
        return declaredSharedID(field.IntegrationObjectFieldID, sharedFieldsByID);
    }
    return field.MetadataSource === 'Declared' ? field.ID : null;
}
