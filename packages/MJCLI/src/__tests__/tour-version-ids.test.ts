/**
 * Unit tests for AlignTourVersionIDs. The SQL runs on an in-memory database that has the keys of the
 * real tour tables, and the pending migration is a file on disk with a create as a release records it.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseProvider, SkywayConfig } from '@memberjunction/skyway-core';
import { AlignTourVersionIDs } from '../lib/tour-version-ids';

const TOUR_ID = '60183df8-ab6f-4191-ad00-b270e40b96f5';
const RELEASED_ID = '84c502bd-a8e9-4c84-9e42-4eddd8147161';
const LOCAL_FIRST_ID = '11111111-1111-4111-8111-111111111111';
const LOCAL_SECOND_ID = '22222222-2222-4222-8222-222222222222';

const SQL_SERVER_CREATE = `
DECLARE @ID_95b198677b8b UNIQUEIDENTIFIER,
@TourID_95b198677b8b UNIQUEIDENTIFIER,
@VersionNumber_95b198677b8b INT
SET
  @ID_95b198677b8b = '${RELEASED_ID}'
SET
  @TourID_95b198677b8b = '${TOUR_ID.toUpperCase()}'
SET
  @VersionNumber_95b198677b8b = 1 IF NOT EXISTS (
    SELECT
      1
    FROM
      [\${flyway:defaultSchema}].[TourVersion]
    WHERE
      [ID] = @ID_95b198677b8b
  )
BEGIN
EXEC [\${flyway:defaultSchema}].spCreateTourVersion @ID = @ID_95b198677b8b,
  @TourID = @TourID_95b198677b8b,
  @VersionNumber = @VersionNumber_95b198677b8b
END;`;

const POSTGRESQL_CREATE = `
DO $mj$
DECLARE
  p_ID_95b198677b8b UUID;
  p_TourID_95b198677b8b UUID;
  p_VersionNumber_95b198677b8b INTEGER;
BEGIN
  p_ID_95b198677b8b := '${RELEASED_ID}';
  p_TourID_95b198677b8b := '${TOUR_ID.toUpperCase()}';
  p_VersionNumber_95b198677b8b := 1;
  IF NOT EXISTS (SELECT 1 FROM __mj."TourVersion" WHERE "ID" = p_ID_95b198677b8b) THEN
    PERFORM __mj."spCreateTourVersion"(p_ID := p_ID_95b198677b8b, p_TourID := p_TourID_95b198677b8b, p_VersionNumber := p_VersionNumber_95b198677b8b);
  END IF;
END $mj$;`;

/** The tour tables, with one tour that has two versions and a run of the first version. */
function makeDatabase(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    ATTACH ':memory:' AS __mj;
    ATTACH ':memory:' AS INFORMATION_SCHEMA;
    PRAGMA foreign_keys = ON;
    CREATE TABLE __mj.TourVersion (
      ID TEXT PRIMARY KEY, TourID TEXT NOT NULL, VersionNumber INTEGER NOT NULL CHECK (VersionNumber > 0),
      Definition TEXT NOT NULL, UNIQUE (TourID, VersionNumber));
    CREATE TABLE __mj.Tour (ID TEXT PRIMARY KEY, CurrentVersionID TEXT REFERENCES TourVersion (ID));
    CREATE TABLE __mj.TourRun (ID TEXT PRIMARY KEY, TourVersionID TEXT NOT NULL REFERENCES TourVersion (ID));
    CREATE TABLE INFORMATION_SCHEMA.COLUMNS (TABLE_SCHEMA TEXT, TABLE_NAME TEXT, COLUMN_NAME TEXT);
    INSERT INTO INFORMATION_SCHEMA.COLUMNS VALUES
      ('__mj', 'TourVersion', 'ID'), ('__mj', 'TourVersion', 'TourID'),
      ('__mj', 'TourVersion', 'VersionNumber'), ('__mj', 'TourVersion', 'Definition');
    INSERT INTO __mj.TourVersion VALUES
      ('${LOCAL_FIRST_ID}', '${TOUR_ID}', 1, 'first'), ('${LOCAL_SECOND_ID}', '${TOUR_ID}', 2, 'second');
    INSERT INTO __mj.Tour VALUES ('${TOUR_ID}', '${LOCAL_FIRST_ID}');
    INSERT INTO __mj.TourRun VALUES ('run', '${LOCAL_FIRST_ID}');`);
  return db;
}

function makeProvider(db: DatabaseSync): DatabaseProvider {
  const execute = async (sql: string): Promise<void> => db.exec(sql);
  const query = async <T>(sql: string): Promise<T[]> => db.prepare(sql).all() as T[];
  return {
    Connect: async () => {},
    Disconnect: async () => {},
    Query: query,
    BeginTransaction: async () => {
      db.exec('BEGIN');
      return { Execute: execute, Query: query, Commit: () => execute('COMMIT'), Rollback: () => execute('ROLLBACK') };
    },
    History: { Exists: async () => false } as DatabaseProvider['History'],
  } as DatabaseProvider;
}

describe('AlignTourVersionIDs', () => {
  let migrationsDir: string;
  let db: DatabaseSync;

  beforeEach(() => {
    migrationsDir = mkdtempSync(path.join(tmpdir(), 'mj-tour-version-ids-'));
    db = makeDatabase();
  });

  afterEach(() => {
    db.close();
    rmSync(migrationsDir, { recursive: true, force: true });
  });

  it.each([
    ['core migration on SQL Server', '__mj', SQL_SERVER_CREATE],
    ['core migration on PostgreSQL', '__mj', POSTGRESQL_CREATE],
    ['Open App migration', '__mj_App', SQL_SERVER_CREATE],
  ])('gives a version the ID of a pending %s and moves the tour and its runs to it', async (_name, historySchema, create) => {
    writeFileSync(path.join(migrationsDir, 'V202612221907__v6.3.x__Metadata_Sync.sql'), create);
    const probe: SkywayConfig = {
      Provider: makeProvider(db),
      Migrations: { Locations: [migrationsDir], DefaultSchema: historySchema },
    };

    expect(await AlignTourVersionIDs(probe, '__mj')).toBe(1);

    expect(db.prepare('SELECT * FROM __mj.TourVersion ORDER BY VersionNumber').all()).toEqual([
      { ID: RELEASED_ID, TourID: TOUR_ID, VersionNumber: 1, Definition: 'first' },
      { ID: LOCAL_SECOND_ID, TourID: TOUR_ID, VersionNumber: 2, Definition: 'second' },
    ]);
    expect(db.prepare('SELECT CurrentVersionID FROM __mj.Tour').all()).toEqual([{ CurrentVersionID: RELEASED_ID }]);
    expect(db.prepare('SELECT TourVersionID FROM __mj.TourRun').all()).toEqual([{ TourVersionID: RELEASED_ID }]);
  });
});
