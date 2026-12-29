/**
 * Maps a validated Open App manifest to the manifest-derived columns of `MJ: Open Apps`.
 *
 * Shared by fresh installs (`SetAppFields`) and upgrades (`UpgradeApp`) so denormalized
 * manifest columns (`MJVersionRange`, `DisplayName`, `Description`, `Publisher*`, `License`,
 * `Icon`, `Color`, `ConfigurationSchemaJSON`, `Version`, `ManifestJSON`) stay in lockstep
 * across both paths and cannot drift on upgrade (#7693).
 *
 * Deliberately excludes:
 * - Install-provenance / identity columns (`Name`, `RepositoryURL`, `Subpath`, `InstalledByUserID`),
 *   which record how and by whom the app was originally installed (e.g., a `file:` locator or
 *   fork URL, multi-app subpath, and original installer).
 * - Lifecycle state (`Status`, `LastCompletedStep`, `LastCompletedStepTargetVersion`).
 * - `SchemaName`, which fresh install writes unconditionally (`manifest.schema?.name ?? null`)
 *   while upgrade writes only when the new manifest declares a schema.
 */
import type { MJOpenAppEntity } from '@memberjunction/core-entities';
import type { MJAppManifest } from '../manifest/manifest-schema.js';

/**
 * Subset of `MJOpenAppEntity` columns derived directly from `mj-app.json`.
 */
export type ManifestAppFieldUpdates = Pick<
  MJOpenAppEntity,
  | 'DisplayName'
  | 'Description'
  | 'Version'
  | 'Publisher'
  | 'PublisherEmail'
  | 'PublisherURL'
  | 'MJVersionRange'
  | 'License'
  | 'Icon'
  | 'Color'
  | 'ManifestJSON'
  | 'ConfigurationSchemaJSON'
>;

/**
 * Builds the manifest-derived `MJ: Open Apps` column values for a validated manifest.
 * Optional manifest fields coalesce to `null` so removing a field in a newer version clears
 * the stale column instead of retaining the previous version's value.
 */
export function BuildManifestAppFields(manifest: MJAppManifest): ManifestAppFieldUpdates {
  return {
    DisplayName: manifest.displayName,
    Description: manifest.description ?? null,
    Version: manifest.version,
    Publisher: manifest.publisher.name,
    PublisherEmail: manifest.publisher.email ?? null,
    PublisherURL: manifest.publisher.url ?? null,
    MJVersionRange: manifest.mjVersionRange,
    License: manifest.license ?? null,
    Icon: manifest.icon ?? null,
    Color: manifest.color ?? null,
    ManifestJSON: JSON.stringify(manifest),
    ConfigurationSchemaJSON: manifest.configuration ? JSON.stringify(manifest.configuration) : null,
  };
}
