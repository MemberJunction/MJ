/**
 * Gives tour versions the ID that the pending migrations use for them.
 *
 * Saving an active tour, for example with `mj sync push`, makes a row in `TourVersion`. A release
 * migration creates the same version with the ID that it has on the release database, or updates the row
 * when it finds this ID. When the row has another ID, the create stops at the unique key on tour and
 * version number.
 *
 * @module lib/tour-version-ids
 */

import type { DatabaseProvider, SkywayConfig } from '@memberjunction/skyway-core';
import { EscapeSQLString, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { ReadPendingMigrationSql } from './pg-preflight/pending-migrations';

/** The values that identify a tour version. */
interface TourVersionKey {
  ID: string;
  TourID: string;
  VersionNumber: number;
}

/** A tour version of the database and the ID that it gets. */
interface TourVersionIDChange {
  Version: TourVersionKey;
  NewID: string;
}

/**
 * One value of a recorded save. The names of all variables of a record end with the same key:
 * `@TourID_95b198677b8b = '…'` on SQL Server, `p_TourID_95b198677b8b := '…'` on PostgreSQL.
 */
const RECORDED_VALUE_PATTERN = /(?:@|\bp_)(ID|TourID|VersionNumber)_(\w+)\s*:?=\s*'?([0-9A-Fa-f-]{36}|\d+)/g;

/**
 * Gives each tour version that a pending migration also creates the ID of that migration, and moves the
 * tour and its runs to the new ID. Returns the number of versions that got another ID.
 *
 * SIDE EFFECTS: connects with `skywayProbe.Provider`, changes the rows in one transaction, and
 * disconnects. Pass a probe config, not the one the migration will use.
 *
 * @param coreSchema - The schema of the tour tables. An Open App's migrations also write their tours there.
 */
export async function AlignTourVersionIDs(skywayProbe: SkywayConfig, coreSchema: string): Promise<number> {
  const recorded = readRecordedVersions(await ReadPendingMigrationSql(skywayProbe));
  const provider = skywayProbe.Provider;
  if (!provider || recorded.length === 0) return 0;

  await provider.Connect();
  try {
    const columns = await readVersionColumns(provider, coreSchema);
    if (columns.length === 0) return 0;
    const changes = await findChanges(provider, coreSchema, recorded);
    const scripts = changes.map((change) => buildChangeSQL(coreSchema, columns, change));
    if (scripts.length > 0) await applyChanges(provider, scripts);
    return scripts.length;
  } finally {
    await provider.Disconnect();
  }
}

/** The tour versions that the scripts create. */
function readRecordedVersions(scripts: readonly string[]): TourVersionKey[] {
  const records = new Map<string, Partial<Record<keyof TourVersionKey, string>>>();
  for (const script of scripts) {
    if (!script.includes('spCreateTourVersion')) continue;
    for (const [, column, key, value] of script.matchAll(RECORDED_VALUE_PATTERN)) {
      records.set(key, { ...records.get(key), [column]: value });
    }
  }
  return [...records.values()].flatMap(({ ID, TourID, VersionNumber }) =>
    ID && TourID && VersionNumber ? [{ ID, TourID, VersionNumber: Number(VersionNumber) }] : [],
  );
}

/** The columns of the `TourVersion` table. Empty when the database does not have the table yet. */
async function readVersionColumns(provider: DatabaseProvider, schema: string): Promise<string[]> {
  const rows = await provider.Query<{ Name: string }>(
    `SELECT COLUMN_NAME AS "Name" FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = '${EscapeSQLString(schema)}' AND TABLE_NAME = 'TourVersion'`,
  );
  return rows.map((row) => row.Name);
}

/** The versions of the database that have another ID than the recorded version of the same tour and number. */
async function findChanges(provider: DatabaseProvider, schema: string, recorded: readonly TourVersionKey[]): Promise<TourVersionIDChange[]> {
  const recordedIDs = new Map(recorded.map((version) => [tourAndNumber(version), version.ID]));
  const versions = await provider.Query<TourVersionKey>(`SELECT "ID", "TourID", "VersionNumber" FROM "${schema}"."TourVersion"`);
  return versions.flatMap((version) => {
    const newID = recordedIDs.get(tourAndNumber(version));
    return newID && !UUIDsEqual(newID, version.ID) ? [{ Version: version, NewID: newID }] : [];
  });
}

function tourAndNumber(version: TourVersionKey): string {
  return `${NormalizeUUID(version.TourID)}|${version.VersionNumber}`;
}

/**
 * The SQL that gives one version its new ID. A copy of the row gets the new ID, because the tour and its
 * runs have foreign keys to the old one. The old row first moves to a free version number, because the
 * unique key allows each number once. SQL Server and PostgreSQL both accept names in double quotes.
 */
function buildChangeSQL(schema: string, columns: readonly string[], change: TourVersionIDChange): string {
  const { ID: oldID, TourID, VersionNumber } = change.Version;
  const versions = `"${schema}"."TourVersion"`;
  const copied = columns
    .filter((name) => name !== 'ID' && name !== 'VersionNumber')
    .map((name) => `"${name}"`)
    .join(', ');
  return `
    UPDATE ${versions} SET "VersionNumber" = (SELECT MAX("VersionNumber") + 1 FROM ${versions} WHERE "TourID" = '${TourID}') WHERE "ID" = '${oldID}';
    INSERT INTO ${versions} ("ID", "VersionNumber", ${copied}) SELECT '${change.NewID}', ${VersionNumber}, ${copied} FROM ${versions} WHERE "ID" = '${oldID}';
    UPDATE "${schema}"."Tour" SET "CurrentVersionID" = '${change.NewID}' WHERE "CurrentVersionID" = '${oldID}';
    UPDATE "${schema}"."TourRun" SET "TourVersionID" = '${change.NewID}' WHERE "TourVersionID" = '${oldID}';
    DELETE FROM ${versions} WHERE "ID" = '${oldID}';`;
}

/** Runs the scripts in one transaction. */
async function applyChanges(provider: DatabaseProvider, scripts: readonly string[]): Promise<void> {
  const transaction = await provider.BeginTransaction();
  try {
    for (const script of scripts) await transaction.Execute(script);
    await transaction.Commit();
  } catch (error: unknown) {
    await transaction.Rollback();
    throw error;
  }
}
